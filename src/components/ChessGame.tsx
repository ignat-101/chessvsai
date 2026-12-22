"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ProfileModal, { type Skin, type ProfileTab } from "./ProfileModal";
import { describeChaosDuel } from "@/lib/chaos-guide";
import { CHAOS_CARDS, ChaosState, cardLabel, chaosBotMove, chaosBotSalvo, chaosMove, chaosSalvo, chaosTargets, newChaosGame, restoreChaosGame } from "@/lib/chaos";
import { Board, Castle, Color, Kind, Piece, VALUE, applyMove, hasLegalMove, inCheck, initialBoard, kingIndex, legalTargets, sq } from "@/lib/chess";
import { Action, AiResult, computeAiMove } from "@/lib/cheat-ai";
import { requestAccess, requestDonation, type PublicAccess } from "@/lib/access";
import { EndpointCallError, callEndpoint, cloudAvailable, openExternal, readStored, storageKey, tg, waitForTelegramBridge, writeStored } from "@/lib/telegram";
import { useMiniAppViewport } from "@/lib/useMiniAppViewport";
import { CHANNEL_URL, DONATION_OPTIONS, createGameId, validGameId } from "../../tgcloud/lib/monetization.js";
import { complaintLine, endLine, greetingLine, thinkingLine } from "../../tgcloud/lib/dialogue.js";

interface MoveRec { san: string; side: Color; cheat?: string; }
interface LastAi { cheat: string | null; cheatCode?: string; move: number; }
interface GameState {
  board: Board; castle: Castle; moves: MoveRec[]; lost: { w: Piece[]; b: Piece[] };
  last: { from: number; to: number } | null; lastCheat: boolean; status: "playing" | "won" | "lost" | "draw";
  reason: string; lastAi: LastAi | null; complaints: number;
}
interface Bubble { text: string; cheat?: string; cheatCode?: string; complaint?: boolean; }
interface Session { gameId: string; game: GameState; level: number; bubble?: Bubble; pendingAi?: boolean; mode?: "classic" | "chaos"; chaos?: ChaosState; }
interface RatedMatch { gameId: string; game: GameState; revision: number; bubble: Bubble | null; level?: number; animation?: { player: GameState; actions: GameState[] }; }

const FIG: Record<Kind, string> = { K: "♔", Q: "♕", R: "♖", B: "♗", N: "♘", P: "" };
const PIECE_NAMES: Record<Kind, string> = { K: "король", Q: "ферзь", R: "ладья", B: "слон", N: "конь", P: "пешка" };
const LEVELS = [{ name: "Честный", icon: "😇" }, { name: "Хитрый", icon: "😏" }, { name: "Наглый", icon: "😈" }, { name: "Хаос", icon: "🤡" }];

function newGame(): GameState {
  return { board: initialBoard(), castle: { K: true, Q: true }, moves: [], lost: { w: [], b: [] }, last: null, lastCheat: false, status: "playing", reason: "", lastAi: null, complaints: 0 };
}

function validSession(value: unknown): value is Session {
  if (!value || typeof value !== "object") return false;
  const session = value as Partial<Session>;
  const game = session.game;
  return validGameId(session.gameId) && !!game && Array.isArray(game.board) && game.board.length === 64 &&
    game.board.every((piece) => piece === null || (!!piece && (piece.c === "w" || piece.c === "b") && Object.prototype.hasOwnProperty.call(PIECE_NAMES, piece.t) && typeof piece.id === "number")) &&
    Array.isArray(game.moves) && game.moves.every((move) => typeof move.san === "string" && (move.side === "w" || move.side === "b")) &&
    !!game.lost && Array.isArray(game.lost.w) && Array.isArray(game.lost.b) && !!game.castle && typeof game.castle.K === "boolean" && typeof game.castle.Q === "boolean" &&
    ["playing", "won", "lost", "draw"].includes(game.status) && typeof game.reason === "string" &&
    (session.mode !== "chaos" || (!!session.chaos && Array.isArray(session.chaos.board) && session.chaos.board.length === 64 &&
      ["w", "b"].includes(session.chaos.turn) && Object.prototype.hasOwnProperty.call(CHAOS_CARDS, session.chaos.card) &&
      (Number.isInteger(session.chaos.remaining) && session.chaos.remaining >= 1 && session.chaos.remaining <= 4) && Array.isArray(session.chaos.moves) &&
      !!session.chaos.lost && Array.isArray(session.chaos.lost.w) && Array.isArray(session.chaos.lost.b) &&
      ["playing", "won", "lost", "draw"].includes(session.chaos.status)));
}

/** Reopen an existing rated match without creating or scoring another game. */
async function synchronizeRated(id: string, level: number): Promise<{ match: RatedMatch; recovered: boolean }> {
  try {
    return { match: await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id, level }), recovered: false };
  } catch (error) {
    if (!(error instanceof EndpointCallError) || !["GAME_REUSED", "GAME_NOT_RESERVED", "GAME_NOT_FOUND"].includes(error.code ?? "")) throw error;
    let match: RatedMatch | null;
    try { match = await callEndpoint<RatedMatch | null>("ratedGame", { action: "current" }); }
    catch (currentError) {
      if (currentError instanceof EndpointCallError && currentError.code === "INVALID_ACTION") throw new Error("Сохранённая партия больше недоступна. Начните новую партию.");
      throw currentError;
    }
    if (!match || !validGameId(match.gameId)) throw new Error("Сохранённая партия больше недоступна. Начните новую партию.");
    return { match, recovered: true };
  }
}

function restoreGame(game: GameState): GameState { return { ...game, lastAi: game.lastAi ?? null, complaints: Number.isInteger(game.complaints) ? game.complaints : 0 }; }

function doMove(g: GameState, from: number, to: number, cheat?: string): GameState {
  const p = g.board[from];
  if (!p) return g;
  const res = applyMove(g.board, from, to, g.castle);
  let san: string;
  if (res.castled) san = to === 62 ? "O-O" : "O-O-O";
  else {
    const cap = res.captured ? "x" : "";
    const pre = p.t === "P" ? (res.captured ? "abcdefgh"[from % 8] : "") : FIG[p.t];
    san = `${pre}${cap}${sq(to)}${res.promoted ? "=♕" : ""}`;
  }
  const lost = { ...g.lost };
  if (res.captured) lost[res.captured.c] = [...lost[res.captured.c], res.captured];
  return { ...g, board: res.board, castle: res.castle, moves: [...g.moves, { san, side: p.c, cheat }], lost, last: { from, to }, lastCheat: !!cheat };
}

function applyAction(g: GameState, action: Action, cheat?: string): GameState {
  if (action.kind === "move") return doMove(g, action.from, action.to, cheat);
  const board = g.board.slice();
  const old = board[action.at];
  if (old?.t === "K") return g;
  const lost = { ...g.lost };
  if (old) lost[old.c] = [...lost[old.c], old];
  if (action.kind === "spawn") {
    const id = Math.max(1000, ...board.filter((piece): piece is Piece => !!piece).map((piece) => piece.id)) + 1;
    board[action.at] = { c: "b", t: action.piece, id };
    return { ...g, board, lost, last: { from: action.at, to: action.at }, lastCheat: true, moves: [...g.moves, { san: `${FIG[action.piece]}@${sq(action.at)}`, side: "b", cheat }] };
  }
  board[action.at] = null;
  return { ...g, board, lost, last: { from: action.at, to: action.at }, lastCheat: true, moves: [...g.moves, { san: `${old ? FIG[old.t] : ""}${sq(action.at)}✕`, side: "b", cheat }] };
}

function judgeAfterAi(g: GameState): GameState {
  if (kingIndex(g.board, "w") < 0) return { ...g, status: "lost", reason: "Ваш король захвачен" };
  if (kingIndex(g.board, "b") < 0) return { ...g, status: "won", reason: "Король соперника исчез" };
  if (!hasLegalMove(g.board, "w", g.castle)) return inCheck(g.board, "w") ? { ...g, status: "lost", reason: "Мат" } : { ...g, status: "draw", reason: "Пат" };
  return g;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const toCells = (board: Board) => board.map((piece) => piece ? piece.c + piece.t : "");

function PieceImg({ p, size }: { p: { c: Color; t: Kind }; size: number }) {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src={`/pieces/${p.c}${p.t}.svg`} alt="" width={size} height={size} draggable={false} />;
}

function Captured({ pieces, adv }: { pieces: Piece[]; adv: number }) {
  const sorted = [...pieces].sort((a, b) => VALUE[b.t] - VALUE[a.t]);
  return <div className="captured-pieces flex h-5 items-center">{sorted.map((piece, i) => <span key={piece.id + "-" + i} className={i > 0 && sorted[i - 1].t !== piece.t ? "ml-1" : "-ml-2 first:ml-0"}><PieceImg p={piece} size={20} /></span>)}{adv > 0 && <span className="ml-2 text-xs font-bold text-[#a09d99]">+{adv}</span>}</div>;
}

function BotIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><path d="M12 3v3m-2-3h4M6 8h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2Z" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"/><path d="M8 13h.01M16 13h.01M9 17h6M2 12v4m20-4v4" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/><circle cx="12" cy="3" r="1.5" fill="currentColor"/></svg>;
}

type BotMood = "idle" | "thinking" | "cheat" | "complaint" | "happy" | "sad";

/** The same little robot from the animated campaign, driven by the real game state. */
function BotMascot({ mood }: { mood: BotMood }) {
  const status: Record<BotMood, string> = {
    idle: "ЧитБот ждёт ваш ход", thinking: "ЧитБот думает", cheat: "ЧитБот схитрил",
    complaint: "ЧитБот отвечает на жалобу", happy: "ЧитБот радуется", sad: "ЧитБот расстроен",
  };
  return <div className={`bot-mascot bot-mascot--${mood}`} role="img" aria-label={status[mood]} data-bot-mood={mood}>
    <svg viewBox="0 0 100 110" aria-hidden="true" focusable="false">
      <path className="bot-antenna" d="M50 15V6" stroke="#c6f35c" strokeWidth="4" strokeLinecap="round" />
      <circle className="bot-signal" cx="50" cy="6" r="5" fill="#c6f35c" />
      <path className="bot-arm bot-arm-left" d="M23 84 9 96" stroke="#8ba580" strokeWidth="6" strokeLinecap="round" />
      <path className="bot-arm bot-arm-right" d="M77 84 91 96" stroke="#8ba580" strokeWidth="6" strokeLinecap="round" />
      <rect x="20" y="73" width="60" height="30" rx="10" fill="#374b39" stroke="#101a13" strokeWidth="3" />
      <path d="m53 77-12 13h9l-4 9 16-15h-9l4-7z" fill="#c6f35c" />
      <rect x="7" y="17" width="86" height="62" rx="17" fill="#50684c" stroke="#101a13" strokeWidth="3" />
      <rect x="15" y="24" width="70" height="47" rx="11" fill="#15231a" />
      <g className="bot-eyes" fill="#c6f35c"><circle cx="33" cy="43" r="6" /><circle cx="67" cy="43" r="6" /></g>
      {mood === "thinking" ? <path d="M43 59h14" stroke="#f3efe3" strokeWidth="3" strokeLinecap="round" /> :
        mood === "sad" ? <path d="M40 63q10-10 20 0" fill="none" stroke="#f3efe3" strokeWidth="3" strokeLinecap="round" /> :
        <path d="M40 57q10 12 20 0" fill="none" stroke="#f3efe3" strokeWidth="3" strokeLinecap="round" />}
    </svg>
  </div>;
}

export default function ChessGame() {
  const [game, setGame] = useState<GameState>(newGame);
  const [selected, setSelected] = useState<number | null>(null);
  const [thinking, setThinking] = useState(false);
  const [chaosEffect, setChaosEffect] = useState<{ at: number; kind: "aim" | "salvo-aim" | "hit" | "block" | "splash" } | null>(null);
  const [chaosResolving, setChaosResolving] = useState(false);
  const chaosBusy = useRef(false);
  const [mode, setMode] = useState<"classic" | "chaos">("classic");
  const [draftMode, setDraftMode] = useState<"classic" | "chaos">("classic");
  const [showChaosRules, setShowChaosRules] = useState(false);
  const [chaos, setChaos] = useState<ChaosState | null>(null);
  const [level, setLevel] = useState(2);
  const [draftLevel, setDraftLevel] = useState(2);
  const [showSetup, setShowSetup] = useState(false);
  const [bubble, setBubble] = useState<Bubble>({ text: "Привет! Я играю по своим правилам. 😉" });
  const [user, setUser] = useState<{ name: string; photo?: string }>({ name: "Вы" });
  const [access, setAccess] = useState<PublicAccess | null>(null);
  const [showGate, setShowGate] = useState(false);
  const [checking, setChecking] = useState(false);
  const [gateError, setGateError] = useState("");
  const [ready, setReady] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [initAttempt, setInitAttempt] = useState(0);
  const [starting, setStarting] = useState(false);
  const [showDonate, setShowDonate] = useState(false);
  const [donating, setDonating] = useState<string | null>(null);
  const [donationMessage, setDonationMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState<"game" | ProfileTab>("game");
  const [skin, setSkin] = useState<Skin>({ id: "classic", name: "Классика", stars: 0, light: "#eeeed2", dark: "#769656" });
  const applySkin = useCallback((value: Skin) => setSkin(value), []);
  const closeProfile = useCallback(() => setPage("game"), []);
  const closeChaosRules = useCallback(() => {
    writeStored(storageKey("chaos-guide-seen-v2"), true);
    setShowChaosRules(false);
  }, []);
  const { shellRef, boardAreaRef, boardSize } = useMiniAppViewport();
  const token = useRef(0);
  const strip = useRef<HTMLDivElement>(null);
  const donateRef = useRef<HTMLDivElement>(null);
  const gateRef = useRef<HTMLDivElement>(null);
  const setupRef = useRef<HTMLDivElement>(null);
  const chaosRulesRef = useRef<HTMLDivElement>(null);
  const pendingLevel = useRef(2);
  const pendingMode = useRef<"classic" | "chaos">("classic");
  const firstGame = useRef(false);
  const pendingId = useRef<string | null>(null);
  const gameId = useRef<string | null>(null);
  const bubbleRef = useRef<Bubble>(bubble);
  const startingRef = useRef(false);
  const initializedAttempt = useRef<number | null>(null);
  const revision = useRef(0);
  const restartId = useRef<string | null>(null);
  const sessionCloud = useRef(false);
  const closeGate = useCallback(() => {
    setShowGate(false);
    // Cancelling a blocked restart must not silently start it later from the channel button.
    if (ready && pendingId.current) { pendingId.current = null; restartId.current = null; }
  }, [ready]);

  useEffect(() => { bubbleRef.current = bubble; }, [bubble]);

  useEffect(() => {
    if (!chaosEffect || chaosEffect.kind === "aim" || chaosEffect.kind === "salvo-aim") return;
    const timer = setTimeout(() => setChaosEffect(null), 1300);
    return () => clearTimeout(timer);
  }, [chaosEffect]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    if (initializedAttempt.current === initAttempt && gameId.current) return;
    initializedAttempt.current = initAttempt;
    setAccessError("");
    setReady(false);
    void (async () => {
      await waitForTelegramBridge();
      const webApp = tg();
      sessionCloud.current = cloudAvailable();
      try {
        webApp?.ready(); webApp?.expand(); webApp?.setHeaderColor?.("#262522"); webApp?.setBackgroundColor?.("#262522"); webApp?.disableVerticalSwipes?.();
        const telegramUser = webApp?.initDataUnsafe?.user;
        if (telegramUser) setUser({ name: telegramUser.first_name || telegramUser.username || "Вы", photo: telegramUser.photo_url });
      } catch { /* вне Telegram */ }
      if (sessionCloud.current) void callEndpoint<{ skin: Skin }>("profile", { action: "appearance" }).then((result) => setSkin(result.skin)).catch(() => {});
      const saved = readStored<Session>(storageKey("session"));
      const restored = validSession(saved) ? saved : null;
      const id = gameId.current ?? restored?.gameId ?? createGameId();
      gameId.current = id;
      const restoredGame = restored ? restoreGame(restored.game) : newGame();
      if (restored) {
        setGame(restoredGame);
        if (typeof restored.level === "number" && restored.level >= 0 && restored.level <= 3) setLevel(restored.level);
        if (restored.bubble && typeof restored.bubble.text === "string") setBubble(restored.bubble);
      } else setBubble({ text: greetingLine() });
      if (!restored) { firstGame.current = true; setDraftLevel(2); setShowSetup(true); return; }
      const restoredMode = restored.mode === "chaos" && restored.chaos ? "chaos" : "classic";
      setMode(restoredMode); setDraftMode(restoredMode);
      const restoredChaos = restoredMode === "chaos" && restored.chaos ? restoreChaosGame(restored.chaos) : null;
      if (restoredChaos) { setChaos(restoredChaos); if (!readStored<boolean>(storageKey("chaos-guide-seen-v2"))) setShowChaosRules(true); }
      pendingMode.current = restoredMode;
      pendingLevel.current = restored.level ?? 2;
      const result = await requestAccess("start", id);
      if (gameId.current !== id) return;
      setAccess(result);
      if (!result.allowed) { pendingId.current = id; setShowGate(true); return; }
      if (restoredChaos) {
        if (restoredChaos.turn === "b" && restoredChaos.status === "playing") void runChaosBot(restoredChaos, token.current, id, restored.level ?? 2);
      } else if (sessionCloud.current) {
        const { match, recovered } = await synchronizeRated(id, restored.level ?? 2);
        if (gameId.current !== id) return;
        if (recovered) { gameId.current = match.gameId; setNotice("Открыта актуальная партия с сервера."); }
        revision.current = match.revision;
        if (typeof match.level === "number") setLevel(match.level);
        setGame({ ...match.game, complaints: restoredGame.complaints });
        if (match.bubble) setBubble(match.bubble);
      } else if (restored?.pendingAi && restoredGame.status === "playing") void runAi(restoredGame, token.current, restored.level ?? 2);
      setReady(true);
    })().catch((error) => { setAccessError(error instanceof Error ? error.message : "Не удалось загрузить партию. Проверьте соединение и попробуйте ещё раз."); setReady(false); });
    // Инициализация зависит только от явной повторной попытки; gameId стабилен при StrictMode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initAttempt]);

  useEffect(() => {
    if (!ready || !gameId.current || thinking) return;
    writeStored(storageKey("session"), { gameId: gameId.current, game, level, bubble, pendingAi: false, mode, ...(chaos && mode === "chaos" ? { chaos } : {}) } satisfies Session);
  }, [game, level, bubble, ready, thinking, mode, chaos]);

  useEffect(() => { if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth; }, [game.moves.length]);

  useEffect(() => {
    if (game.status === "playing") return;
    setBubble({ text: endLine(game.status, bubbleRef.current.text) });
    if (game.status === "won") tg()?.HapticFeedback?.notificationOccurred("success");
    if (game.status === "lost") tg()?.HapticFeedback?.notificationOccurred("error");
  }, [game.status]);

  useEffect(() => {
    if (!showDonate && !showGate && !showSetup && !showChaosRules) return;
    const dialog = showChaosRules ? chaosRulesRef.current : showGate ? gateRef.current : showDonate ? donateRef.current : setupRef.current;
    const previousFocus = document.activeElement as HTMLElement | null;
    const first = dialog?.querySelector<HTMLElement>("button, a, [tabindex='0']");
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { if (showChaosRules) { closeChaosRules(); return; } setShowDonate(false); closeGate(); if (ready) setShowSetup(false); return; }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], [tabindex='0']"));
      if (!focusable.length) return;
      const firstItem = focusable[0]; const lastItem = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus(); }
      if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previousFocus?.focus?.(); };
  }, [showDonate, showGate, showSetup, showChaosRules, ready, closeGate, closeChaosRules]);

  const targets = useMemo(() => selected !== null && game.status === "playing" && !thinking && ready ? (mode === "chaos" ? chaosTargets(game.board, selected) : legalTargets(game.board, selected, game.castle)) : [], [selected, game, thinking, ready, mode]);
  const haptic = { light: () => tg()?.HapticFeedback?.impactOccurred("light"), err: () => tg()?.HapticFeedback?.notificationOccurred("error"), ok: () => tg()?.HapticFeedback?.notificationOccurred("success") };

  function chaosView(c: ChaosState, previous: GameState): GameState {
    return { ...previous, board: c.board, moves: c.moves, lost: c.lost, last: c.last, lastCheat: false, status: c.status, reason: c.reason, lastAi: c.moves.some(m => m.side === "b") ? { cheat: "Карта хаоса", move: c.moves.length } : null };
  }

  function saveChaos(c: ChaosState, id: string, currentLevel: number) {
    const view = chaosView(c, newGame());
    writeStored(storageKey("session"), { gameId: id, game: view, level: currentLevel, mode: "chaos", chaos: c } satisfies Session);
  }

  const chaosDelay = (ms: number) => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? Math.min(ms, 100) : ms;

  function showChaosResult(before: ChaosState, after: ChaosState, target: number, isSalvo: boolean) {
    const at = before.card === "reverse" ? 63 - target : target;
    if (isSalvo) setChaosEffect({ at, kind: after.salvo?.hit ? "hit" : "splash" });
    else if (before.board[target]) setChaosEffect({ at, kind: after.duel?.defended ? "block" : "hit" });
    else setChaosEffect(null);
  }

  async function runChaosBot(start: ChaosState, myToken: number, id: string, currentLevel: number) {
    setThinking(true);
    let next = start;
    while (next.status === "playing" && next.turn === "b") {
      const card = CHAOS_CARDS[next.card];
      setBubble({ text: `Беру карту «${card.name}»: ${card.description.toLowerCase()}.`, cheat: `Карта: ${card.name}` });
      await sleep(chaosDelay(650));
      if (token.current !== myToken) return;
      const isSalvo = next.card === "salvo";
      const action = isSalvo ? null : chaosBotMove(next);
      const target = isSalvo ? chaosBotSalvo(next) : action!.to;
      if (isSalvo || next.board[target]) {
        setChaosEffect({ at: target, kind: isSalvo ? "salvo-aim" : "aim" });
        await sleep(chaosDelay(650));
        if (token.current !== myToken) return;
      }
      const before = next;
      next = isSalvo ? chaosSalvo(next, target) : chaosMove(next, action!.from, target);
      saveChaos(next, id, currentLevel);
      const frame = next;
      setChaos(frame); setGame(previous => chaosView(frame, previous));
      showChaosResult(before, frame, target, isSalvo);
      await sleep(chaosDelay(850));
      if (token.current !== myToken) return;
    }
    if (next.status === "playing") setBubble({ text: `Теперь твоя карта: «${CHAOS_CARDS[next.card].name}». Удиви меня!` });
    setThinking(false);
  }

  async function playChaos(from: number | null, to: number) {
    if (!chaos || chaos.turn !== "w" || !gameId.current || chaosBusy.current) return;
    const id = gameId.current; const myToken = token.current;
    const isSalvo = chaos.card === "salvo";
    if (!isSalvo && from === null) return;
    chaosBusy.current = true; setThinking(true); setChaosResolving(true); setSelected(null); haptic.light();
    if (isSalvo || chaos.board[to]) {
      setChaosEffect({ at: to, kind: isSalvo ? "salvo-aim" : "aim" });
      await sleep(chaosDelay(650));
      if (token.current !== myToken) return;
    }
    const next = isSalvo ? chaosSalvo(chaos, to) : chaosMove(chaos, from!, to);
    saveChaos(next, id, level);
    setChaos(next); setGame(previous => chaosView(next, previous));
    showChaosResult(chaos, next, to, isSalvo);
    setChaosResolving(false); chaosBusy.current = false;
    if (next.status === "playing" && next.turn === "b") void runChaosBot(next, myToken, id, level);
    else {
      setThinking(false);
      if (next.status === "playing") setBubble({ text: `Твой ход! Карта «${CHAOS_CARDS[next.card].name}»: ${CHAOS_CARDS[next.card].description.toLowerCase()}.` });
    }
  }

  async function runAi(g: GameState, myToken: number, aiLevel = level) {
    setThinking(true);
    const previous = bubbleRef.current.text;
    setBubble({ text: thinkingLine(previous) });
    const started = Date.now();
    let result: AiResult;
    if (sessionCloud.current) {
      try {
        const cloud = await callEndpoint<AiResult>("aiMove", { board: toCells(g.board), level: aiLevel, moveNo: g.moves.length, previous });
        if (!Array.isArray(cloud.actions) || typeof cloud.message !== "string") throw new Error("INVALID_AI_RESULT");
        result = cloud;
      } catch { result = computeAiMove(g.board, aiLevel, g.moves.length, previous); }
    } else result = computeAiMove(g.board, aiLevel, g.moves.length, previous);
    await sleep(Math.max(0, 800 - (Date.now() - started)));
    if (token.current !== myToken) return;

    if (result.end) {
      setGame({ ...g, status: result.end === "mate" ? "won" : "draw", reason: result.end === "mate" ? "Мат боту" : "Пат" });
      setThinking(false); return;
    }
    setBubble({ text: result.message, cheat: result.cheat ?? undefined, cheatCode: result.cheatCode });
    if (result.cheat) haptic.err(); else haptic.light();
    let next = { ...g, lastAi: result.actions.length ? { cheat: result.cheat, cheatCode: result.cheatCode, move: g.moves.length + 1 } : g.lastAi };
    setGame(next);
    for (let i = 0; i < result.actions.length; i++) {
      if (i > 0) { await sleep(750); if (token.current !== myToken) return; }
      next = applyAction(next, result.actions[i], result.cheat ?? undefined);
      setGame(next);
    }
    await sleep(500);
    if (token.current !== myToken) return;
    setGame(judgeAfterAi(next)); setThinking(false);
  }

  function play(from: number, to: number) {
    if (!ready || thinking || game.status !== "playing") return;
    if (mode === "chaos") { void playChaos(from, to); return; }
    if (sessionCloud.current) { void playRated(from, to); return; }
    const moved = doMove(game, from, to);
    setSelected(null); haptic.light();
    if (!hasLegalMove(moved.board, "b")) {
      const mate = inCheck(moved.board, "b");
      setGame({ ...moved, status: mate ? "won" : "draw", reason: mate ? "Мат боту" : "Пат" });
      return;
    }
    setGame(moved);
    if (gameId.current) writeStored(storageKey("session"), { gameId: gameId.current, game: moved, level, pendingAi: true } satisfies Session);
    void runAi(moved, token.current);
  }

  async function playRated(from: number, to: number) {
    const id = gameId.current;
    if (!id || thinking) return;
    const myToken = token.current;
    const started = Date.now();
    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    setThinking(true); setSelected(null); haptic.light();
    // Show the player's legal move immediately; the server still decides the result.
    setGame(doMove(game, from, to));
    setBubble({ text: thinkingLine(bubbleRef.current.text) });
    try {
      const match = await callEndpoint<RatedMatch>("ratedGame", { action: "move", gameId: id, revision: revision.current, from, to, level, previous: bubbleRef.current.text });
      if (myToken !== token.current) return;
      revision.current = match.revision;
      if (!reduceMotion) {
        // Keep the player's and bot's positions in separate renders even on a fast connection.
        await sleep(Math.max(0, 480 - (Date.now() - started)));
        if (myToken !== token.current) return;
        if (match.animation?.player) setGame({ ...match.animation.player, complaints: game.complaints });
        await sleep(260);
        if (myToken !== token.current) return;
        if (match.bubble) setBubble(match.bubble);
        if (match.bubble?.cheat) haptic.err(); else if (match.animation?.actions.length) haptic.light();
        for (const frame of match.animation?.actions ?? []) {
          setGame({ ...frame, complaints: game.complaints });
          await sleep(620);
          if (myToken !== token.current) return;
        }
      } else if (match.bubble) setBubble(match.bubble);
      // The final board, outcome and rating are always taken from the server.
      setGame({ ...match.game, complaints: game.complaints });
      if (match.bubble) setBubble(match.bubble);
    } catch {
      if (myToken !== token.current) return;
      try {
        const { match, recovered } = await synchronizeRated(id, level);
        if (myToken !== token.current) return;
        if (recovered) gameId.current = match.gameId;
        revision.current = match.revision; setGame({ ...match.game, complaints: game.complaints });
        if (typeof match.level === "number") setLevel(match.level);
        if (match.bubble) setBubble(match.bubble);
        setNotice(recovered ? "Открыта актуальная партия с сервера." : "Партия синхронизирована с сервером. Проверьте позицию.");
      } catch { setReady(false); setAccessError("Не удалось синхронизировать партию. Проверьте соединение."); }
    } finally { if (myToken === token.current) setThinking(false); }
  }

  function onSquare(i: number) {
    if (!ready || game.status !== "playing" || thinking) return;
    if (mode === "chaos" && chaos?.card === "salvo" && chaos.turn === "w") { void playChaos(null, i); return; }
    if (selected !== null && targets.includes(i)) { play(selected, i); return; }
    const piece = game.board[i];
    if (piece && piece.c === "w") setSelected(i === selected ? null : i); else setSelected(null);
  }

  async function finishStart(id: string, chosenLevel: number) {
    const nextMode = pendingMode.current;
    // Starting a sandbox cannot erase an unfinished rated loss.
    if (nextMode === "chaos" && mode === "classic" && sessionCloud.current && ready && game.status === "playing" && gameId.current) {
      await callEndpoint<RatedMatch>("ratedGame", { action: "resign", gameId: gameId.current, revision: revision.current });
    }
    const match = sessionCloud.current && nextMode === "classic" ? await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id, level: chosenLevel }) : null;
    const freshChaos = nextMode === "chaos" ? newChaosGame() : null;
    setMode(nextMode); setDraftMode(nextMode); setChaos(freshChaos);
    if (freshChaos && !readStored<boolean>(storageKey("chaos-guide-seen-v2"))) setShowChaosRules(true);
    setLevel(match?.level ?? chosenLevel); firstGame.current = false; setShowSetup(false);
    token.current++; chaosBusy.current = false; setChaosResolving(false); setChaosEffect(null); gameId.current = id; revision.current = match?.revision ?? 0; restartId.current = null;
    setGame(freshChaos ? chaosView(freshChaos, newGame()) : match?.game ?? newGame()); setSelected(null); setThinking(false); setReady(true);
    setBubble(freshChaos ? { text: `Полный хаос! Твоя карта: «${CHAOS_CARDS[freshChaos.card].name}».` } : match?.bubble ?? { text: greetingLine(bubbleRef.current.text, true) });
  }

  async function restart() {
    if (startingRef.current) return;
    if (!ready && pendingId.current) { setShowGate(true); return; }
    startingRef.current = true; setStarting(true); setAccessError("");
    const id = restartId.current ?? (firstGame.current ? gameId.current : null) ?? createGameId();
    pendingLevel.current = draftLevel;
    pendingMode.current = draftMode;
    restartId.current = id;
    try {
      const result = await requestAccess("start", id);
      setAccess(result);
      if (!result.allowed) { pendingId.current = id; setShowSetup(false); setGateError(""); setShowGate(true); return; }
      await finishStart(id, pendingLevel.current);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось начать партию. Проверьте соединение и попробуйте ещё раз.";
      setAccessError(message);
    } finally { startingRef.current = false; setStarting(false); }
  }

  async function resign() {
    if (game.status !== "playing" || !ready || thinking) return;
    if (mode === "classic" && sessionCloud.current && gameId.current) {
      setThinking(true);
      try {
        const match = await callEndpoint<RatedMatch>("ratedGame", { action: "resign", gameId: gameId.current, revision: revision.current });
        revision.current = match.revision; setGame(match.game); setSelected(null);
      } catch { setReady(false); setAccessError("Не удалось синхронизировать результат. Повторите попытку."); }
      finally { setThinking(false); }
      return;
    }
    token.current++; setThinking(false); setSelected(null);
    if (mode === "chaos" && chaos) setChaos({ ...chaos, status: "lost", reason: "Вы сдались" });
    setGame((previous) => ({ ...previous, status: "lost", reason: "Вы сдались" }));
  }

  function complain() {
    if (thinking) return;
    const count = game.complaints + 1;
    const last = game.lastAi;
    const text = complaintLine({ cheat: last?.cheat, cheatCode: last?.cheatCode, hasMove: !!last, count, previous: bubbleRef.current.text });
    setGame((previous) => ({ ...previous, complaints: count }));
    setBubble({ text, cheat: last?.cheat ?? undefined, cheatCode: last?.cheatCode, complaint: true });
    haptic.light();
  }

  async function confirmSubscription() {
    if (checking) return;
    setChecking(true); setGateError("");
    try {
      const id = pendingId.current;
      const result = await requestAccess(id ? "checkAndStart" : "check", id ?? undefined);
      setAccess(result);
      if (id && result.allowed) await finishStart(id, pendingLevel.current);
      pendingId.current = null; setShowGate(false);
      setNotice("Доступ открыт.");
    } catch (error) { setGateError(error instanceof Error ? error.message : "Не удалось открыть доступ. Попробуйте ещё раз."); }
    finally { setChecking(false); }
  }

  async function support(optionId: string) {
    if (donating) return;
    if (!cloudAvailable()) { setDonationMessage("Оплата доступна только внутри Telegram Mini App. В браузере деньги не списываются."); return; }
    setDonating(optionId); setDonationMessage("");
    try {
      const result = await requestDonation(optionId);
      const webApp = tg();
      if (webApp?.openInvoice) {
        webApp.openInvoice(result.invoiceUrl, (status) => {
          setDonating(null);
          if (status === "paid") { setDonationMessage("Спасибо за поддержку! ⭐ Вы сделали шахматный хаос чуточку лучше."); setNotice("Спасибо за поддержку! ⭐"); }
          else if (status === "cancelled") setDonationMessage("Оплата отменена. Ничего не списано.");
          else if (status === "pending") setDonationMessage("Платёж обрабатывается Telegram. Подождите подтверждения.");
          else setDonationMessage("Оплата не прошла. Попробуйте ещё раз.");
        });
      } else { openExternal(result.invoiceUrl); setDonating(null); setDonationMessage("Счёт открыт в Telegram. После оплаты дождитесь подтверждения."); }
    } catch { setDonating(null); setDonationMessage("Не удалось открыть счёт. Попробуйте ещё раз."); }
  }

  const checkSq = mode === "chaos" ? -1 : inCheck(game.board, "w") ? kingIndex(game.board, "w") : inCheck(game.board, "b") ? kingIndex(game.board, "b") : -1;
  const score = (pieces: Piece[]) => pieces.reduce((sum, piece) => sum + VALUE[piece.t], 0);
  const diff = score(game.lost.b) - score(game.lost.w);
  let moveNum = 0;

  return <div ref={shellRef} className="game-shell">
    <div className={`game-content${mode === "chaos" ? " game-content--chaos" : ""}`}>
    <div className="top-bar">
    <div ref={strip} className="move-strip hide-scroll flex w-full items-center gap-1.5 overflow-x-auto whitespace-nowrap bg-[#21201d] text-[13px] font-semibold text-[#c3c2c1]">
      {game.moves.length === 0 && <span className="text-[#7d7b79]">Ваш ход, белые</span>}
      {game.moves.map((move, i) => { if (move.side === "w") moveNum++; return <span key={i} className="flex items-center gap-1">{move.side === "w" && <span className="text-[#7d7b79]">{moveNum}.</span>}<span className={move.cheat ? "rounded bg-[#a33a32] px-1 text-white" : i === game.moves.length - 1 ? "rounded bg-[#3c3a37] px-1 text-white" : ""}>{move.san}</span></span>; })}
    </div></div>

      <div className="access-bar">
        <span className="access-chip"><span className={`access-dot${access?.subscribed ? " access-dot-active" : ""}`} /><span>{access?.subscribed ? "Доступ открыт" : `Бесплатно: ${Math.min(access?.gamesStarted ?? 0, 3)} / 3`}</span></span>
        <div className="access-actions"><button type="button" className="access-link" onClick={() => { setGateError(""); setShowGate(true); }}>Канал ↗</button></div>
      </div>

      <div className="opponent-row">
        <div className="avatar bot-avatar" aria-hidden="true"><BotIcon /></div>
        <div className="player-details"><div className="player-name"><span>ЧитБот</span><span className="level-badge">{mode === "chaos" ? "🃏 Полный хаос" : `${LEVELS[level].icon} ${LEVELS[level].name}`}</span></div><Captured pieces={game.lost.w} adv={diff < 0 ? -diff : 0} /></div>
        <button type="button" className="complaint-button" aria-label="Пожаловаться на ход" onClick={complain} disabled={thinking || !ready} title="Пожаловаться на последний ход бота; доска не изменится"><span aria-hidden="true">🚩</span><span className="complaint-full">Пожаловаться</span><span className="complaint-short">Жалоба</span></button>
      </div>

      <div className="bot-dialogue">
        <BotMascot mood={thinking ? "thinking" : game.status === "won" ? "sad" : game.status === "lost" ? "happy" : bubble.complaint ? "complaint" : bubble.cheat ? "cheat" : "idle"} />
        <div key={game.moves.length + (thinking ? "t" : "") + (bubble.complaint ? `c${game.complaints}` : "")} className={`bot-bubble ${bubble.complaint ? "pop bubble-complaint" : bubble.cheat ? "shake bubble-cheat" : "pop"}`} title={bubble.text} aria-live="polite" aria-atomic="true">
          {mode === "classic" && (bubble.complaint ? <span className="bubble-label complaint-label" title="Ход не изменён">⚖ Жалоба №{game.complaints}<span className="complaint-label-detail">: ход не изменён</span></span> : bubble.cheat && <span className="bubble-label cheat-label"><span className="cheat-label-full">🚨 Нелегальный ход: </span><span className="cheat-label-short">🚨 </span>{bubble.cheat}</span>)}
          {mode === "chaos" && chaos && <div className="chaos-info" role="status">
            <div className={`chaos-card chaos-card--${chaos.card}`}><strong>{CHAOS_CARDS[chaos.card].name}</strong><span>{chaos.turn === "w" ? "Ваш ход" : "Ход бота"} · {CHAOS_CARDS[chaos.card].description}</span><button type="button" className="chaos-help" onClick={() => setShowChaosRules(true)} aria-label="Правила полного хаоса">?</button></div>
            <div className="chaos-meta">{chaos.card === "salvo" ? <>Залп без карты защиты · короли в безопасности</> : <>Карта атаки: <b>{cardLabel(chaos.attack)}</b> · козырь: <b>{chaos.trump}</b></>}{(chaos.card === "double" || chaos.card === "four") && <> · осталось: <b>{chaos.remaining}</b></>}</div>
            {chaos.salvo ? <div className="chaos-detail">{chaos.salvo.actor === "w" ? "Ваш" : "Залп бота"}{chaos.salvo.actor === "w" ? " залп" : ""} в {sq(chaos.salvo.at)}: {chaos.salvo.hit ? "попадание!" : chaos.salvo.protectedKing ? "король защищён" : "промах"}.</div> : chaos.duel && <div className="chaos-detail">Последняя атака: {cardLabel(chaos.duel.attack)} против {cardLabel(chaos.duel.defense)} — {describeChaosDuel(chaos.duel, chaos.trump)}.</div>}
            {game.status === "playing" && <div className="chaos-prompt">{chaosResolving ? (chaosEffect?.kind === "salvo-aim" ? "Залп! Целимся в клетку…" : "Атака! Соперник тянет карту защиты…") : thinking ? (chaosEffect?.kind === "salvo-aim" ? "Бот готовит залп!" : chaosEffect?.kind === "aim" ? "Бот атакует — тянем защиту…" : "Бот выбирает ход…") : chaos.card === "salvo" ? "Нажмите любую клетку: чужая фигура — попадание." : selected === null ? "Выберите свою фигуру, затем клетку." : "Пустая клетка — ход; чужая фигура — попытка взятия."}</div>}
          </div>}
          {(mode !== "chaos" || bubble.complaint) && <span className={thinking ? "animate-pulse" : ""}>{bubble.text}</span>}
        </div>
      </div>
      <div ref={boardAreaRef} className="board-area"><div className="chess-board relative select-none overflow-hidden rounded-[4px] shadow-[0_6px_24px_rgba(0,0,0,0.5)]" style={{ width: boardSize ?? undefined, height: boardSize ?? undefined, touchAction: "manipulation" }} aria-label="Шахматная доска">
        <div className="grid h-full w-full grid-cols-8 grid-rows-8">
          {Array.from({ length: 64 }, (_, i) => {
            const row = Math.floor(i / 8); const file = i % 8; const dark = (row + file) % 2 === 1;
            const isLast = game.last && (game.last.from === i || game.last.to === i);
            const highlight = selected === i ? dark ? "#bbcb2b" : "#f6f669" : isLast ? game.lastCheat ? dark ? "#d9655c" : "#f4a09a" : dark ? "#bbcb2b" : "#f6f669" : null;
            const isTarget = targets.includes(i); const piece = game.board[i]; const coordColor = dark ? skin.light : skin.dark;
            return <div key={i} role="button" tabIndex={0} aria-label={`Клетка ${sq(i)}${piece ? `, ${piece.c === "w" ? "белый" : "чёрный"} ${PIECE_NAMES[piece.t]}` : ""}`} data-square={sq(i)} onClick={() => onSquare(i)} onKeyDown={(event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); onSquare(i); } }} className="relative" style={{ background: highlight ?? (dark ? skin.dark : skin.light) }}>
              {checkSq === i && <div className="absolute inset-0" style={{ background: "radial-gradient(ellipse at center, rgba(255,0,0,1) 0%, rgba(231,0,0,1) 25%, rgba(169,0,0,0) 89%, rgba(158,0,0,0) 100%)" }} />}
              {isTarget && !piece && <div className="absolute left-1/2 top-1/2 h-[32%] w-[32%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-black/15" />}
              {isTarget && piece && <div className="absolute inset-0" style={{ background: "radial-gradient(transparent 0%, transparent 79%, rgba(0,0,0,0.15) 80%)" }} />}
              {file === 0 && <span className="absolute left-[3px] top-[1px] text-[10px] font-bold leading-none sm:text-xs" style={{ color: coordColor }}>{8 - row}</span>}
              {row === 7 && <span className="absolute bottom-[1px] right-[3px] text-[10px] font-bold leading-none sm:text-xs" style={{ color: coordColor }}>{"abcdefgh"[file]}</span>}
            </div>;
          })}
        </div>
        <div className="pointer-events-none absolute inset-0">{game.board.map((piece, i) => piece ? <div key={piece.id} data-piece-id={piece.id} className="piece-position absolute" style={{ width: "12.5%", height: "12.5%", left: `${(i % 8) * 12.5}%`, top: `${Math.floor(i / 8) * 12.5}%`, zIndex: selected === i || game.last?.to === i ? 3 : 2 }}><img key={game.last?.to === i ? game.moves.length : 0} src={`/pieces/${piece.c}${piece.t}.svg`} alt="" draggable={false} className={`h-full w-full${game.last?.to === i ? " piece-hop" : ""}`} /></div> : null)}</div>
        {mode === "chaos" && chaosEffect && <div aria-hidden="true" key={`${chaosEffect.at}-${chaosEffect.kind}-${game.moves.length}`} className={`chaos-impact chaos-impact--${chaosEffect.kind}`} style={{ left: `${(chaosEffect.at % 8) * 12.5}%`, top: `${Math.floor(chaosEffect.at / 8) * 12.5}%` }}><span>{chaosEffect.kind === "salvo-aim" || chaosEffect.kind === "aim" ? "⌖" : chaosEffect.kind === "block" ? "🛡" : chaosEffect.kind === "splash" ? "💧" : "💥"}</span></div>}
        {game.lastCheat && game.last && <div className="pop pointer-events-none absolute z-10 grid aspect-square w-[5.5%] place-items-center rounded-full bg-[#e0483c] text-[10px] font-black leading-none text-white shadow ring-1 ring-white/70" style={{ left: `${((game.last.to % 8) + 1) * 12.5}%`, top: `${Math.floor(game.last.to / 8) * 12.5}%`, transform: "translate(-105%, 8%)" }}>!</div>}
        {game.status !== "playing" && <div className="board-overlay pop absolute inset-0 z-20 grid place-items-center bg-black/55 p-4"><div className="game-over-card w-full max-w-[280px] overflow-hidden rounded-xl bg-[#262522] text-center shadow-2xl"><div className={`game-over-title px-4 py-4 text-xl font-extrabold ${game.status === "won" ? "bg-[#81b64c]" : game.status === "lost" ? "bg-[#a33a32]" : "bg-[#5d5b58]"}`}>{game.status === "won" ? "Вы победили! 🏆" : game.status === "lost" ? "Вы проиграли" : "Ничья"}</div><div className="game-over-body px-4 pb-4 pt-3"><p className="game-over-reason mb-3 text-sm text-[#c3c2c1]">{game.reason}</p><button type="button" onClick={() => { setDraftLevel(level); setShowSetup(true); }} disabled={starting || thinking} className="game-over-button btn-green w-full rounded-lg py-3 text-base">{starting ? "Открываем…" : "Новая партия"}</button></div></div></div>}
      </div></div>

      <div className="player-row">{user.photo ? <img src={user.photo} alt="" className="avatar player-avatar object-cover" /> : <div className="avatar player-avatar">{user.name.slice(0, 1).toUpperCase()}</div>}<div className="player-details"><div className="player-name truncate">{user.name}</div><Captured pieces={game.lost.b} adv={diff > 0 ? diff : 0} /></div>{game.status === "playing" && <div className="turn-badge">{!ready ? "Загрузка…" : chaosResolving ? "Атака…" : thinking ? "Ход бота…" : "Ваш ход"}</div>}</div>

      <div className="game-actions"><button type="button" onClick={() => void resign()} disabled={game.status !== "playing" || !ready || thinking} className="btn-gray disabled:opacity-50">🏳️ Сдаться</button><button type="button" onClick={() => { if (!ready && pendingId.current) { setShowGate(true); return; } setDraftLevel(level); setShowSetup(true); }} disabled={starting || thinking || (!ready && !accessError && !pendingId.current && !firstGame.current)} className="btn-green disabled:opacity-50">{starting ? "Открываем…" : "♟️ Новая партия"}</button></div>
      <nav className="bottom-nav" aria-label="Навигация по приложению">{([['game','♟','Игра'],['leaderboard','♜','Рейтинг'],['friends','♞','Друзья'],['skins','◈','Скины'],['profile','●','Профиль']] as const).map(([id, icon, label]) => <button type="button" key={id} className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}><span aria-hidden="true">{icon}</span><small>{label}</small></button>)}</nav>
    </div>
    {accessError && !showSetup && !showGate && !showChaosRules ? <div className="inline-notice" role="alert">{accessError} <button type="button" onClick={() => setInitAttempt((value) => value + 1)}>Повторить</button> <button type="button" onClick={() => { setDraftMode(mode); setDraftLevel(level); setShowSetup(true); }}>Новая партия</button></div> : !accessError && notice && <div className="inline-notice" role="status">{notice}</div>}

    {page !== "game" && <ProfileModal tab={page} onClose={closeProfile} onSkin={applySkin} onSupport={() => { setDonationMessage(""); setShowDonate(true); }} />}

    {showSetup && <div className="modal-backdrop"><div className="modal-card setup-card" role="dialog" aria-modal="true" aria-labelledby="setup-title" ref={setupRef}>
      {ready && <button type="button" className="modal-close" aria-label="Отменить" onClick={() => setShowSetup(false)}>×</button>}
      <div className="modal-kicker"><span>♟</span> НОВАЯ ПАРТИЯ</div><h2 id="setup-title">Выберите режим</h2>
      <div className="setup-modes" role="group" aria-label="Режим игры"><button type="button" aria-pressed={draftMode === "classic"} onClick={() => setDraftMode("classic")}>♟ Классический</button><button type="button" aria-pressed={draftMode === "chaos"} onClick={() => setDraftMode("chaos")}>🃏 Полный хаос без правил</button></div>
      {draftMode === "chaos" && <div className="chaos-intro"><p>🎯 Цель: взять все фигуры бота, кроме короля.</p><p>♟ Ходите куда угодно. 🃏 Карты меняют ход и могут отбить взятие.</p><button type="button" onClick={() => setShowChaosRules(true)}>Как играть? →</button><small>Без рейтинга · сохранение на устройстве</small></div>}
      <p className="modal-copy">{draftMode === "classic" ? "Уровень нельзя изменить во время партии." : "Карты тянутся случайно. Партия хранится на этом устройстве."}{ready && mode === "classic" && game.status === "playing" ? " Перезапуск незавершённой рейтинговой партии засчитывается как поражение." : ""}</p>
      {draftMode === "classic" && <div className="setup-levels" role="group" aria-label="Уровень бота">{LEVELS.map((item, i) => <button key={item.name} type="button" onClick={() => setDraftLevel(i)} aria-pressed={draftLevel === i} className={draftLevel === i ? "active" : ""}><span aria-hidden="true">{item.icon}</span>{item.name}</button>)}</div>}
      {accessError && <p className="setup-error" role="alert">{accessError} Попробуйте ещё раз.</p>}
      <button type="button" className="modal-primary" disabled={starting} onClick={() => void restart()}>{starting ? "Открываем…" : "Начать партию"}</button>
      {ready && <button type="button" className="modal-dismiss" onClick={() => setShowSetup(false)}>Продолжить текущую</button>}
    </div></div>}

    {showChaosRules && <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) closeChaosRules(); }}><div className="modal-card chaos-rules-modal" ref={chaosRulesRef} role="dialog" aria-modal="true" aria-labelledby="chaos-rules-title">
      <div className="modal-kicker">♟ ШАХМАТЫ + КАРТЫ</div><h2 id="chaos-rules-title">Как играть в хаос</h2>
      <div className="chaos-steps">
        <p><b>1. Цель</b> Возьмите все фигуры бота, кроме короля. Королей брать нельзя.</p>
        <p><b>2. Ход</b> Выберите свою фигуру, затем любую пустую клетку. Чтобы напасть — нажмите чужую фигуру.</p>
        <p><b>3. Карта действия</b> В начале хода она выпадает сама: +2 и +4 дают несколько попыток, пропуск — ещё один ход, переворот меняет расположение фигур, дикая карта превращает фигуру в ферзя.</p>
        <p><b>4. Морской залп ⚓</b> Если выпала эта карта, нажмите любую клетку. Чужая фигура на ней будет снята без карты защиты; пустая или своя клетка — промах. Королей не задеть. Бот стреляет так же.</p>
        <p><b>5. Взятие и защита</b> При нападении противник автоматически тянет защитную карту. Старшая карта той же масти или козырь против другой масти отбивает атаку. Иначе фигура взята. Отбитая атака тоже тратит попытку.</p>
        <p className="chaos-example"><b>Пример:</b> если козырь ♥, атаку 9♠ отобьют 10♠ или любая ♥. Если 9♠ сама козырь, её побьёт только старшая ♠.</p>
        <p><b>Подсказки на доске:</b> ⌖ — прицел, 💥 — попадание, 🛡 — защита, 💧 — промах. Пока идёт атака, дождитесь результата.</p><p>Карта атаки и козырь показаны над доской. Карты случайны; партия без рейтинга.</p>
      </div>
      <button type="button" className="modal-primary" onClick={closeChaosRules}>Понятно!</button>
    </div></div>}

    {showGate && <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) closeGate(); }}><div className="modal-card gate-card" role="dialog" aria-modal="true" aria-labelledby="gate-title" aria-describedby="gate-description" ref={gateRef}>
      <button type="button" className="modal-close" aria-label="Закрыть" onClick={closeGate}>×</button>
      <div className="modal-kicker"><span>♟</span> ШАХМАТЫ × TELEGRAM</div><h2 id="gate-title">Подписка на канал</h2>
      <p id="gate-description" className="modal-copy">Первые три партии бесплатны. Для продолжения подпишитесь на наш канал и подтвердите это кнопкой ниже.</p>
      <div className="channel-card"><span>♟</span><span><strong>ЧитБот · шахматный хаос</strong><small>@chessagainstai</small></span></div>
      <button type="button" className="modal-primary" onClick={() => openExternal(CHANNEL_URL)}>Открыть канал ↗</button>
      <button type="button" className="modal-secondary" disabled={checking} onClick={() => void confirmSubscription()}>{checking ? "Открываем…" : "Я подписался — продолжить"}</button>
      {gateError && <p className="modal-status" role="alert">{gateError}</p>}
      <button type="button" className="modal-dismiss" onClick={closeGate}>Не сейчас</button>
    </div></div>}

    {showDonate && <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setShowDonate(false); }}><div className="modal-card donation-card" role="dialog" aria-modal="true" aria-labelledby="donate-title" aria-describedby="donate-description" ref={donateRef}>
      <button type="button" className="modal-close" aria-label="Закрыть" onClick={() => setShowDonate(false)}>×</button><div className="modal-kicker"><span>★</span> ДОБРОВОЛЬНАЯ ПОДДЕРЖКА</div><h2 id="donate-title">Покормите ЧитБота.</h2><p id="donate-description" className="modal-copy">Если хаос вам понравился — поддержите проект в Telegram Stars. Это совершенно необязательно.</p><div className="donation-options">{DONATION_OPTIONS.map((option) => <button type="button" key={option.id} disabled={!!donating} onClick={() => void support(option.id)}><span className="donation-emoji" aria-hidden="true">{option.icon}</span><strong>{option.label}</strong><span>{donating === option.id ? "Открываем…" : `⭐ ${option.stars}`}</span><small>{option.description}</small></button>)}</div>{donationMessage && <p className="modal-status" role="status">{donationMessage}</p>}<button type="button" className="modal-dismiss" onClick={() => setShowDonate(false)}>Вернуться к игре</button>
    </div></div>}
  </div>;
}
