"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ProfileModal, { type Skin, type ProfileTab } from "./ProfileModal";
import { Board, Castle, Color, Kind, Piece, VALUE, applyMove, hasLegalMove, inCheck, initialBoard, kingIndex, legalTargets, sq } from "@/lib/chess";
import { Action, AiResult, computeAiMove } from "@/lib/cheat-ai";
import { requestAccess, requestDonation, type PublicAccess } from "@/lib/access";
import { callEndpoint, cloudAvailable, openExternal, readStored, storageKey, tg, waitForTelegramBridge, writeStored } from "@/lib/telegram";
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
interface Session { gameId: string; game: GameState; level: number; bubble?: Bubble; pendingAi?: boolean; }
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
    game.board.every((piece) => piece === null || (!!piece && (piece.c === "w" || piece.c === "b") && Object.hasOwn(PIECE_NAMES, piece.t) && typeof piece.id === "number")) &&
    Array.isArray(game.moves) && game.moves.every((move) => typeof move.san === "string" && (move.side === "w" || move.side === "b")) &&
    !!game.lost && Array.isArray(game.lost.w) && Array.isArray(game.lost.b) && !!game.castle && typeof game.castle.K === "boolean" && typeof game.castle.Q === "boolean" &&
    ["playing", "won", "lost", "draw"].includes(game.status) && typeof game.reason === "string";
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
  const { shellRef, boardAreaRef, boardSize } = useMiniAppViewport();
  const token = useRef(0);
  const strip = useRef<HTMLDivElement>(null);
  const donateRef = useRef<HTMLDivElement>(null);
  const gateRef = useRef<HTMLDivElement>(null);
  const setupRef = useRef<HTMLDivElement>(null);
  const pendingLevel = useRef(2);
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
      pendingLevel.current = restored.level ?? 2;
      const result = await requestAccess("start", id);
      if (gameId.current !== id) return;
      setAccess(result);
      if (!result.allowed) { pendingId.current = id; setShowGate(true); return; }
      if (sessionCloud.current) {
        const match = await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id, level: restored.level ?? 2 });
        if (gameId.current !== id) return;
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
    writeStored(storageKey("session"), { gameId: gameId.current, game, level, bubble, pendingAi: false } satisfies Session);
  }, [game, level, bubble, ready, thinking]);

  useEffect(() => { if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth; }, [game.moves.length]);

  useEffect(() => {
    if (game.status === "playing") return;
    setBubble({ text: endLine(game.status, bubbleRef.current.text) });
    if (game.status === "won") tg()?.HapticFeedback?.notificationOccurred("success");
    if (game.status === "lost") tg()?.HapticFeedback?.notificationOccurred("error");
  }, [game.status]);

  useEffect(() => {
    if (!showDonate && !showGate && !showSetup) return;
    const dialog = showGate ? gateRef.current : showDonate ? donateRef.current : setupRef.current;
    const previousFocus = document.activeElement as HTMLElement | null;
    const first = dialog?.querySelector<HTMLElement>("button, a, [tabindex='0']");
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setShowDonate(false); closeGate(); if (ready) setShowSetup(false); return; }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], [tabindex='0']"));
      if (!focusable.length) return;
      const firstItem = focusable[0]; const lastItem = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus(); }
      if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previousFocus?.focus?.(); };
  }, [showDonate, showGate, showSetup, ready, closeGate]);

  const targets = useMemo(() => selected !== null && game.status === "playing" && !thinking && ready ? legalTargets(game.board, selected, game.castle) : [], [selected, game, thinking, ready]);
  const haptic = { light: () => tg()?.HapticFeedback?.impactOccurred("light"), err: () => tg()?.HapticFeedback?.notificationOccurred("error"), ok: () => tg()?.HapticFeedback?.notificationOccurred("success") };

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
        const match = await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id, level });
        if (myToken !== token.current) return;
        revision.current = match.revision; setGame({ ...match.game, complaints: game.complaints });
        if (match.bubble) setBubble(match.bubble);
        setNotice("Партия синхронизирована с сервером. Проверьте позицию.");
      } catch { setReady(false); setAccessError("Не удалось синхронизировать партию. Проверьте соединение."); }
    } finally { if (myToken === token.current) setThinking(false); }
  }

  function onSquare(i: number) {
    if (!ready || game.status !== "playing" || thinking) return;
    if (selected !== null && targets.includes(i)) { play(selected, i); return; }
    const piece = game.board[i];
    if (piece && piece.c === "w") setSelected(i === selected ? null : i); else setSelected(null);
  }

  async function finishStart(id: string, chosenLevel: number) {
    const match = sessionCloud.current ? await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id, level: chosenLevel }) : null;
    setLevel(match?.level ?? chosenLevel); firstGame.current = false; setShowSetup(false);
    token.current++; gameId.current = id; revision.current = match?.revision ?? 0; restartId.current = null;
    setGame(match?.game ?? newGame()); setSelected(null); setThinking(false); setReady(true);
    setBubble(match?.bubble ?? { text: greetingLine(bubbleRef.current.text, true) });
  }

  async function restart() {
    if (startingRef.current) return;
    if (!ready && pendingId.current) { setShowGate(true); return; }
    startingRef.current = true; setStarting(true); setAccessError("");
    const id = restartId.current ?? (firstGame.current ? gameId.current : null) ?? createGameId();
    pendingLevel.current = draftLevel;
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
    if (sessionCloud.current && gameId.current) {
      setThinking(true);
      try {
        const match = await callEndpoint<RatedMatch>("ratedGame", { action: "resign", gameId: gameId.current, revision: revision.current });
        revision.current = match.revision; setGame(match.game); setSelected(null);
      } catch { setReady(false); setAccessError("Не удалось синхронизировать результат. Повторите попытку."); }
      finally { setThinking(false); }
      return;
    }
    token.current++; setThinking(false); setSelected(null); setGame((previous) => ({ ...previous, status: "lost", reason: "Вы сдались" }));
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

  const checkSq = inCheck(game.board, "w") ? kingIndex(game.board, "w") : inCheck(game.board, "b") ? kingIndex(game.board, "b") : -1;
  const score = (pieces: Piece[]) => pieces.reduce((sum, piece) => sum + VALUE[piece.t], 0);
  const diff = score(game.lost.b) - score(game.lost.w);
  let moveNum = 0;

  return <div ref={shellRef} className="game-shell">
    <div className="game-content">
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
        <div className="player-details"><div className="player-name"><span>ЧитБот</span><span className="level-badge">{LEVELS[level].icon} {LEVELS[level].name}</span></div><Captured pieces={game.lost.w} adv={diff < 0 ? -diff : 0} /></div>
        <button type="button" className="complaint-button" aria-label="Пожаловаться на ход" onClick={complain} disabled={thinking || !ready} title="Пожаловаться на последний ход бота; доска не изменится"><span aria-hidden="true">🚩</span><span className="complaint-full">Пожаловаться</span><span className="complaint-short">Жалоба</span></button>
      </div>

      <div className="bot-dialogue">
        <BotMascot mood={thinking ? "thinking" : game.status === "won" ? "sad" : game.status === "lost" ? "happy" : bubble.complaint ? "complaint" : bubble.cheat ? "cheat" : "idle"} />
        <div key={game.moves.length + (thinking ? "t" : "") + (bubble.complaint ? `c${game.complaints}` : "")} className={`bot-bubble ${bubble.complaint ? "pop bubble-complaint" : bubble.cheat ? "shake bubble-cheat" : "pop"}`} title={bubble.text} aria-live="polite" aria-atomic="true">
          {bubble.complaint ? <span className="bubble-label complaint-label" title="Ход не изменён">⚖ Жалоба №{game.complaints}<span className="complaint-label-detail">: ход не изменён</span></span> : bubble.cheat && <span className="bubble-label cheat-label"><span className="cheat-label-full">🚨 Нелегальный ход: </span><span className="cheat-label-short">🚨 </span>{bubble.cheat}</span>}
          <span className={thinking ? "animate-pulse" : ""}>{bubble.text}</span>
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
        {game.lastCheat && game.last && <div className="pop pointer-events-none absolute z-10 grid aspect-square w-[5.5%] place-items-center rounded-full bg-[#e0483c] text-[10px] font-black leading-none text-white shadow ring-1 ring-white/70" style={{ left: `${((game.last.to % 8) + 1) * 12.5}%`, top: `${Math.floor(game.last.to / 8) * 12.5}%`, transform: "translate(-105%, 8%)" }}>!</div>}
        {game.status !== "playing" && <div className="board-overlay pop absolute inset-0 z-20 grid place-items-center bg-black/55 p-4"><div className="game-over-card w-full max-w-[280px] overflow-hidden rounded-xl bg-[#262522] text-center shadow-2xl"><div className={`game-over-title px-4 py-4 text-xl font-extrabold ${game.status === "won" ? "bg-[#81b64c]" : game.status === "lost" ? "bg-[#a33a32]" : "bg-[#5d5b58]"}`}>{game.status === "won" ? "Вы победили! 🏆" : game.status === "lost" ? "Вы проиграли" : "Ничья"}</div><div className="game-over-body px-4 pb-4 pt-3"><p className="game-over-reason mb-3 text-sm text-[#c3c2c1]">{game.reason}</p><button type="button" onClick={() => { setDraftLevel(level); setShowSetup(true); }} disabled={starting || thinking} className="game-over-button btn-green w-full rounded-lg py-3 text-base">{starting ? "Открываем…" : "Новая партия"}</button></div></div></div>}
      </div></div>

      <div className="player-row">{user.photo ? <img src={user.photo} alt="" className="avatar player-avatar object-cover" /> : <div className="avatar player-avatar">{user.name.slice(0, 1).toUpperCase()}</div>}<div className="player-details"><div className="player-name truncate">{user.name}</div><Captured pieces={game.lost.b} adv={diff > 0 ? diff : 0} /></div>{game.status === "playing" && <div className="turn-badge">{!ready ? "Загрузка…" : thinking ? "Ход бота…" : "Ваш ход"}</div>}</div>

      <div className="game-actions"><button type="button" onClick={() => void resign()} disabled={game.status !== "playing" || !ready || thinking} className="btn-gray disabled:opacity-50">🏳️ Сдаться</button><button type="button" onClick={() => { if (!ready && pendingId.current) { setShowGate(true); return; } setDraftLevel(level); setShowSetup(true); }} disabled={starting || thinking || (!ready && !accessError && !pendingId.current && !firstGame.current)} className="btn-green disabled:opacity-50">{starting ? "Открываем…" : "♟️ Новая партия"}</button></div>
      <nav className="bottom-nav" aria-label="Навигация по приложению">{([['game','♟','Игра'],['leaderboard','♜','Рейтинг'],['friends','♞','Друзья'],['skins','◈','Скины'],['profile','●','Профиль']] as const).map(([id, icon, label]) => <button type="button" key={id} className={page === id ? 'active' : ''} aria-current={page === id ? 'page' : undefined} onClick={() => setPage(id)}><span aria-hidden="true">{icon}</span><small>{label}</small></button>)}</nav>
    </div>
    {accessError ? <div className="inline-notice" role="alert">{accessError} <button type="button" onClick={() => setInitAttempt((value) => value + 1)}>Повторить</button></div> : notice && <div className="inline-notice" role="status">{notice}</div>}

    {page !== "game" && <ProfileModal tab={page} onClose={closeProfile} onSkin={applySkin} onSupport={() => { setDonationMessage(""); setShowDonate(true); }} />}

    {showSetup && <div className="modal-backdrop"><div className="modal-card setup-card" role="dialog" aria-modal="true" aria-labelledby="setup-title" ref={setupRef}>
      {ready && <button type="button" className="modal-close" aria-label="Отменить" onClick={() => setShowSetup(false)}>×</button>}
      <div className="modal-kicker"><span>♟</span> НОВАЯ ПАРТИЯ</div><h2 id="setup-title">Выберите соперника</h2>
      <p className="modal-copy">Уровень нельзя изменить во время партии.{ready && game.status === "playing" ? " Перезапуск незавершённой рейтинговой партии засчитывается как поражение." : ""}</p>
      <div className="setup-levels" role="group" aria-label="Уровень бота">{LEVELS.map((item, i) => <button key={item.name} type="button" onClick={() => setDraftLevel(i)} aria-pressed={draftLevel === i} className={draftLevel === i ? "active" : ""}><span aria-hidden="true">{item.icon}</span>{item.name}</button>)}</div>
      <button type="button" className="modal-primary" disabled={starting} onClick={() => void restart()}>{starting ? "Открываем…" : "Начать партию"}</button>
      {ready && <button type="button" className="modal-dismiss" onClick={() => setShowSetup(false)}>Продолжить текущую</button>}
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
