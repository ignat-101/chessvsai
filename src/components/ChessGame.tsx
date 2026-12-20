"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ProfileModal, { type Skin } from "./ProfileModal";
import { Board, Castle, Color, Kind, Piece, VALUE, applyMove, hasLegalMove, inCheck, initialBoard, kingIndex, legalTargets, sq } from "@/lib/chess";
import { Action, AiResult, computeAiMove } from "@/lib/cheat-ai";
import { requestAccess, requestDonation, type PublicAccess } from "@/lib/access";
import { callEndpoint, cloudAvailable, openExternal, readStored, storageKey, tg, waitForTelegramBridge, writeStored } from "@/lib/telegram";
import { useMiniAppViewport } from "@/lib/useMiniAppViewport";
import { CHANNEL_URL, DONATION_OPTIONS, emptyAccess, createGameId, publicAccess, validGameId } from "../../tgcloud/lib/monetization.js";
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
interface RatedMatch { gameId: string; game: GameState; revision: number; bubble: Bubble | null; }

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

function TelegramIcon() {
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none"><path d="M20.8 4.6 17.5 20c-.2 1-1 1.2-1.7.7l-5-3.7-2.4 2.3c-.3.3-.5.5-1 .5l.4-5 9.2-8.3c.4-.4-.1-.6-.6-.3L5 13.4.8 12c-.9-.3-.9-.9.2-1.3L19.3 3.6c.8-.3 1.5.2 1.5 1Z" fill="currentColor" /></svg>;
}

export default function ChessGame() {
  const [game, setGame] = useState<GameState>(newGame);
  const [selected, setSelected] = useState<number | null>(null);
  const [thinking, setThinking] = useState(false);
  const [level, setLevel] = useState(2);
  const [bubble, setBubble] = useState<Bubble>({ text: "Привет! Я играю по своим правилам. 😉" });
  const [user, setUser] = useState<{ name: string; photo?: string }>({ name: "Вы" });
  const [access, setAccess] = useState<PublicAccess>(() => publicAccess(emptyAccess(), { status: "unknown" }));
  const [ready, setReady] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const [accessError, setAccessError] = useState("");
  const [initAttempt, setInitAttempt] = useState(0);
  const [starting, setStarting] = useState(false);
  const [showGate, setShowGate] = useState(false);
  const [checking, setChecking] = useState(false);
  const [gateMessage, setGateMessage] = useState("");
  const [channelOpened, setChannelOpened] = useState(false);
  const [showDonate, setShowDonate] = useState(false);
  const [donating, setDonating] = useState<string | null>(null);
  const [donationMessage, setDonationMessage] = useState("");
  const [notice, setNotice] = useState("");
  const [showProfile, setShowProfile] = useState(false);
  const [skin, setSkin] = useState<Skin>({ id: "classic", name: "Классика", stars: 0, light: "#eeeed2", dark: "#769656" });
  const applySkin = useCallback((value: Skin) => setSkin(value), []);
  const closeProfile = useCallback(() => setShowProfile(false), []);
  const { shellRef, boardAreaRef, boardSize } = useMiniAppViewport();
  const token = useRef(0);
  const strip = useRef<HTMLDivElement>(null);
  const gateRef = useRef<HTMLDivElement>(null);
  const donateRef = useRef<HTMLDivElement>(null);
  const gameId = useRef<string | null>(null);
  const bubbleRef = useRef<Bubble>(bubble);
  const pendingStart = useRef(false);
  const startingRef = useRef(false);
  const initializedAttempt = useRef<number | null>(null);
  const revision = useRef(0);
  const restartId = useRef<string | null>(null);
  const sessionCloud = useRef(false);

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
      const result = await requestAccess("start", id);
      if (gameId.current !== id) return;
      setAccess(result); setBlocked(!result.allowed);
      if (!result.allowed) { setReady(true); setShowGate(true); return; }
      if (sessionCloud.current) {
        const match = await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id });
        if (gameId.current !== id) return;
        revision.current = match.revision;
        setGame({ ...match.game, complaints: restoredGame.complaints });
        if (match.bubble) setBubble(match.bubble);
      } else if (restored?.pendingAi && restoredGame.status === "playing") void runAi(restoredGame, token.current, restored.level ?? 2);
      setReady(true);
    })().catch((error) => { setAccessError(error instanceof Error ? error.message : "Не удалось загрузить партию. Проверьте соединение и попробуйте ещё раз."); setReady(false); });
    // Инициализация зависит только от явной повторной попытки; gameId стабилен при StrictMode.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initAttempt]);

  useEffect(() => {
    if (!ready || !gameId.current || thinking || blocked) return;
    writeStored(storageKey("session"), { gameId: gameId.current, game, level, bubble, pendingAi: false } satisfies Session);
  }, [game, level, bubble, ready, thinking, blocked]);

  useEffect(() => { if (strip.current) strip.current.scrollLeft = strip.current.scrollWidth; }, [game.moves.length]);

  useEffect(() => {
    if (game.status === "playing") return;
    setBubble({ text: endLine(game.status, bubbleRef.current.text) });
    if (game.status === "won") tg()?.HapticFeedback?.notificationOccurred("success");
    if (game.status === "lost") tg()?.HapticFeedback?.notificationOccurred("error");
    if (ready && access.locked) { pendingStart.current = true; setShowGate(true); }
  }, [game.status, access.locked, ready]);

  useEffect(() => {
    if (!showGate && !showDonate) return;
    const dialog = showGate ? gateRef.current : donateRef.current;
    const previousFocus = document.activeElement as HTMLElement | null;
    const first = dialog?.querySelector<HTMLElement>("button, a, [tabindex='0']");
    first?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setShowGate(false); setShowDonate(false); return; }
      if (event.key !== "Tab" || !dialog) return;
      const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("button:not(:disabled), a[href], [tabindex='0']"));
      if (!focusable.length) return;
      const firstItem = focusable[0]; const lastItem = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === firstItem) { event.preventDefault(); lastItem.focus(); }
      if (!event.shiftKey && document.activeElement === lastItem) { event.preventDefault(); firstItem.focus(); }
    };
    document.addEventListener("keydown", onKey);
    return () => { document.removeEventListener("keydown", onKey); previousFocus?.focus?.(); };
  }, [showGate, showDonate]);

  const targets = useMemo(() => selected !== null && game.status === "playing" && !thinking && ready && !blocked ? legalTargets(game.board, selected, game.castle) : [], [selected, game, thinking, ready, blocked]);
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
    await sleep(300);
    if (token.current !== myToken) return;
    setGame(judgeAfterAi(next)); setThinking(false);
  }

  function play(from: number, to: number) {
    if (!ready || blocked || thinking || game.status !== "playing") return;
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
    setThinking(true); setSelected(null); haptic.light();
    setBubble({ text: thinkingLine(bubbleRef.current.text) });
    try {
      const match = await callEndpoint<RatedMatch>("ratedGame", { action: "move", gameId: id, revision: revision.current, from, to, level, previous: bubbleRef.current.text });
      if (myToken !== token.current) return;
      revision.current = match.revision;
      setGame({ ...match.game, complaints: game.complaints });
      if (match.bubble) setBubble(match.bubble);
      if (match.bubble?.cheat) haptic.err();
    } catch {
      if (myToken !== token.current) return;
      try {
        const match = await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id });
        if (myToken !== token.current) return;
        revision.current = match.revision; setGame({ ...match.game, complaints: game.complaints });
        if (match.bubble) setBubble(match.bubble);
        setNotice("Партия синхронизирована с сервером. Проверьте позицию.");
      } catch { setReady(false); setAccessError("Не удалось синхронизировать партию. Проверьте соединение."); }
    } finally { if (myToken === token.current) setThinking(false); }
  }

  function onSquare(i: number) {
    if (!ready || blocked || game.status !== "playing" || thinking) return;
    if (selected !== null && targets.includes(i)) { play(selected, i); return; }
    const piece = game.board[i];
    if (piece && piece.c === "w") setSelected(i === selected ? null : i); else setSelected(null);
  }

  async function finishStart(id: string) {
    const match = sessionCloud.current ? await callEndpoint<RatedMatch>("ratedGame", { action: "start", gameId: id }) : null;
    token.current++; gameId.current = id; revision.current = match?.revision ?? 0; restartId.current = null;
    setGame(match?.game ?? newGame()); setSelected(null); setThinking(false); setBlocked(false); setReady(true);
    setBubble(match?.bubble ?? { text: greetingLine(bubbleRef.current.text, true) }); setShowGate(false); pendingStart.current = false; setGateMessage("");
  }

  async function restart() {
    if (startingRef.current) return;
    startingRef.current = true; setStarting(true); setAccessError("");
    const id = restartId.current ?? createGameId();
    restartId.current = id;
    try {
      const result = await requestAccess("start", id);
      setAccess(result);
      if (!result.allowed) { pendingStart.current = true; setShowGate(true); setGateMessage(result.membership.message ?? ""); return; }
      await finishStart(id);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Не удалось начать партию. Проверьте соединение и попробуйте ещё раз.";
      if (showGate) setGateMessage(message); else setAccessError(message);
    } finally { startingRef.current = false; setStarting(false); }
  }

  async function resign() {
    if (game.status !== "playing" || !ready || blocked || thinking) return;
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

  function openChannel() { setChannelOpened(true); openExternal(CHANNEL_URL); }

  async function checkSubscription() {
    if (checking || startingRef.current) return;
    setChecking(true); setGateMessage("");
    try {
      const shouldStart = pendingStart.current || blocked;
      const id = shouldStart ? (restartId.current ?? createGameId()) : gameId.current ?? undefined;
      if (shouldStart && id) restartId.current = id;
      const result = await requestAccess(shouldStart ? "checkAndStart" : "check", id);
      setAccess(result);
      if (result.subscribed) {
        if (shouldStart && id && result.allowed) await finishStart(id);
        else setShowGate(false);
        setNotice("Подписка подтверждена! Новые партии доступны.");
        return;
      }
      if (result.membership.status === "not_subscribed") setGateMessage("Подписка пока не найдена. Убедитесь, что подписались с этого аккаунта Telegram, и попробуйте ещё раз.");
      else setGateMessage(result.membership.message ?? "Telegram пока не подтвердил подписку. Попробуйте ещё раз.");
    } catch (error) { setGateMessage(error instanceof Error ? error.message : "Не удалось проверить подписку. Попробуйте ещё раз."); }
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
    <div className="top-bar"><button type="button" className="profile-button" onClick={() => setShowProfile(true)} aria-label="Открыть профиль, рейтинг, друзей и скины"><span className="profile-button-icon" aria-hidden="true">♟</span><span className="profile-button-copy"><strong>Профиль</strong><small>Рейтинг · друзья · скины</small></span><span className="profile-button-arrow" aria-hidden="true">›</span></button>
    <div ref={strip} className="move-strip hide-scroll flex w-full items-center gap-1.5 overflow-x-auto whitespace-nowrap bg-[#21201d] text-[13px] font-semibold text-[#c3c2c1]">
      {game.moves.length === 0 && <span className="text-[#7d7b79]">Ваш ход, белые</span>}
      {game.moves.map((move, i) => { if (move.side === "w") moveNum++; return <span key={i} className="flex items-center gap-1">{move.side === "w" && <span className="text-[#7d7b79]">{moveNum}.</span>}<span className={move.cheat ? "rounded bg-[#a33a32] px-1 text-white" : i === game.moves.length - 1 ? "rounded bg-[#3c3a37] px-1 text-white" : ""}>{move.san}</span></span>; })}
    </div></div>

      <div className="access-bar">
        <span className="access-chip"><span className={`access-dot${access.subscribed ? " access-dot-active" : ""}`} /><span className="access-full">{access.subscribed ? "Подписка активна" : access.gamesStarted >= 3 ? "3 / 3 бесплатных партий" : access.gamesStarted ? `Бесплатно: ${access.gamesStarted} / 3` : "3 партии бесплатно"}</span><span className="access-short">{access.subscribed ? "Подписка" : access.gamesStarted >= 3 ? "3 / 3" : access.gamesStarted ? `${access.gamesStarted} / 3` : "3 бесплатно"}</span></span>
        <div className="access-actions"><button type="button" className="access-link" onClick={() => { setGateMessage(""); setShowGate(true); }}>{access.subscribed ? "Канал" : "Подписаться"}<span aria-hidden="true">↗</span></button><button type="button" className="support-button" aria-label="Поддержать ЧитБота" title="Добровольная поддержка в Telegram Stars" onClick={() => { setDonationMessage(""); setShowDonate(true); }}><span aria-hidden="true">⭐</span><span className="support-full">Поддержать</span><span className="support-short">Stars</span></button></div>
      </div>

      <div className="opponent-row">
        <div className="avatar bot-avatar" aria-hidden="true"><BotIcon /></div>
        <div className="player-details"><div className="player-name"><span>ЧитБот</span><span className="level-badge">{LEVELS[level].icon} {LEVELS[level].name}</span></div><Captured pieces={game.lost.w} adv={diff < 0 ? -diff : 0} /></div>
        <button type="button" className="complaint-button" aria-label="Пожаловаться на ход" onClick={complain} disabled={thinking || !ready || blocked} title="Пожаловаться на последний ход бота; доска не изменится"><span aria-hidden="true">🚩</span><span className="complaint-full">Пожаловаться</span><span className="complaint-short">Жалоба</span></button>
      </div>

      <div key={game.moves.length + (thinking ? "t" : "") + (bubble.complaint ? `c${game.complaints}` : "")} className={`bot-bubble ${bubble.complaint ? "pop bubble-complaint" : bubble.cheat ? "shake bubble-cheat" : "pop"}`} title={bubble.text} aria-live="polite" aria-atomic="true">
        {bubble.complaint ? <span className="bubble-label complaint-label" title="Ход не изменён">⚖ Жалоба №{game.complaints}<span className="complaint-label-detail">: ход не изменён</span></span> : bubble.cheat && <span className="bubble-label cheat-label"><span className="cheat-label-full">🚨 Нелегальный ход: </span><span className="cheat-label-short">🚨 </span>{bubble.cheat}</span>}
        <span className={thinking ? "animate-pulse" : ""}>{bubble.text}</span>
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
        <div className="pointer-events-none absolute inset-0">{game.board.map((piece, i) => piece ? <div key={piece.id} className="absolute" style={{ width: "12.5%", height: "12.5%", left: `${(i % 8) * 12.5}%`, top: `${Math.floor(i / 8) * 12.5}%`, transition: "left 0.22s ease, top 0.22s ease", zIndex: selected === i ? 3 : 2 }}><img src={`/pieces/${piece.c}${piece.t}.svg`} alt="" draggable={false} className="h-full w-full" /></div> : null)}</div>
        {game.lastCheat && game.last && <div className="pop pointer-events-none absolute z-10 grid aspect-square w-[5.5%] place-items-center rounded-full bg-[#e0483c] text-[10px] font-black leading-none text-white shadow ring-1 ring-white/70" style={{ left: `${((game.last.to % 8) + 1) * 12.5}%`, top: `${Math.floor(game.last.to / 8) * 12.5}%`, transform: "translate(-105%, 8%)" }}>!</div>}
        {blocked && game.status === "playing" && <div className="pop absolute inset-0 z-20 grid place-items-center bg-black/65 p-4"><div className="board-gate"><span>🔒</span><strong>Три партии сыграны</strong><p>Подпишитесь на канал, чтобы продолжить.</p><button type="button" className="btn-green rounded-lg px-4 py-2" onClick={() => setShowGate(true)}>Открыть доступ</button></div></div>}
        {game.status !== "playing" && <div className="board-overlay pop absolute inset-0 z-20 grid place-items-center bg-black/55 p-4"><div className="game-over-card w-full max-w-[280px] overflow-hidden rounded-xl bg-[#262522] text-center shadow-2xl"><div className={`game-over-title px-4 py-4 text-xl font-extrabold ${game.status === "won" ? "bg-[#81b64c]" : game.status === "lost" ? "bg-[#a33a32]" : "bg-[#5d5b58]"}`}>{game.status === "won" ? "Вы победили! 🏆" : game.status === "lost" ? "Вы проиграли" : "Ничья"}</div><div className="game-over-body px-4 pb-4 pt-3"><p className="game-over-reason mb-3 text-sm text-[#c3c2c1]">{game.reason}</p><button type="button" onClick={() => void restart()} disabled={starting || thinking} className="game-over-button btn-green w-full rounded-lg py-3 text-base">{starting ? "Открываем…" : "Новая партия"}</button>{access.locked && <p className="game-over-note mt-3 text-xs text-[#d7a95b]">Дальше — подписка на канал</p>}</div></div></div>}
      </div></div>

      <div className="player-row">{user.photo ? <img src={user.photo} alt="" className="avatar player-avatar object-cover" /> : <div className="avatar player-avatar">{user.name.slice(0, 1).toUpperCase()}</div>}<div className="player-details"><div className="player-name truncate">{user.name}</div><Captured pieces={game.lost.b} adv={diff > 0 ? diff : 0} /></div>{game.status === "playing" && <div className="turn-badge">{!ready ? "Загрузка…" : thinking ? "Ход бота…" : "Ваш ход"}</div>}</div>

      <div className="difficulty" role="group" aria-label="Наглость бота">{LEVELS.map((item, i) => <button key={item.name} type="button" onClick={() => setLevel(i)} aria-label={item.name} title={item.name} aria-pressed={level === i} className={`difficulty-option ${level === i ? "difficulty-active" : ""}`}><span aria-hidden="true">{item.icon}</span><span>{item.name}</span></button>)}</div>
      <div className="game-actions"><button type="button" onClick={() => void resign()} disabled={game.status !== "playing" || !ready || blocked || thinking} className="btn-gray disabled:opacity-50">🏳️ Сдаться</button><button type="button" onClick={() => void restart()} disabled={starting || thinking || (!ready && !accessError)} className="btn-green disabled:opacity-50">{starting ? "Открываем…" : "♟️ Новая партия"}</button></div>
    </div>
    {accessError ? <div className="inline-notice" role="alert">{accessError} <button type="button" onClick={() => setInitAttempt((value) => value + 1)}>Повторить</button></div> : notice && <div className="inline-notice" role="status">{notice}</div>}

    {showProfile && <ProfileModal onClose={closeProfile} onSkin={applySkin} />}

    {showGate && <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setShowGate(false); }}><div className="modal-card gate-card" role="dialog" aria-modal="true" aria-labelledby="gate-title" aria-describedby="gate-description" ref={gateRef}>
      <button type="button" className="modal-close" aria-label="Закрыть" onClick={() => setShowGate(false)}>×</button><div className="modal-kicker"><span>03</span> ШАХМАТЫ × TELEGRAM</div><div className="modal-icon"><TelegramIcon /></div><h2 id="gate-title">{access.subscribed ? "Подписка активна" : access.gamesStarted >= 3 ? <>Три партии сыграны.<br />Что дальше?</> : "Подписка на канал"}</h2><p id="gate-description" className="modal-copy">Первые 3 партии бесплатны. Подпишитесь на канал — и играйте дальше без ограничений.</p><div className="channel-card"><span className="channel-avatar"><TelegramIcon /></span><span><strong>ЧитБот · шахматный хаос</strong><small>@chessagainstai</small></span><span className="channel-arrow" aria-hidden="true">↗</span></div><button type="button" className="modal-primary" onClick={openChannel}><TelegramIcon /> Открыть канал</button><button type="button" className="modal-secondary" disabled={checking} onClick={() => void checkSubscription()}>{checking ? "Проверяем подписку…" : "Я подписался — проверить"}</button>{gateMessage ? <p className="modal-status" role="status">{gateMessage}</p> : channelOpened ? <p className="modal-status" role="status">После подписки вернитесь сюда и нажмите «Проверить».</p> : <p className="modal-status">Каждая новая партия, включая перезапуск, считается. Уже начатую партию можно доиграть.</p>}<button type="button" className="modal-dismiss" onClick={() => setShowGate(false)}>Не сейчас</button>
    </div></div>}

    {showDonate && <div className="modal-backdrop" onClick={(event) => { if (event.target === event.currentTarget) setShowDonate(false); }}><div className="modal-card donation-card" role="dialog" aria-modal="true" aria-labelledby="donate-title" aria-describedby="donate-description" ref={donateRef}>
      <button type="button" className="modal-close" aria-label="Закрыть" onClick={() => setShowDonate(false)}>×</button><div className="modal-kicker"><span>★</span> ДОБРОВОЛЬНАЯ ПОДДЕРЖКА</div><h2 id="donate-title">Покормите ЧитБота.</h2><p id="donate-description" className="modal-copy">Если хаос вам понравился — поддержите проект в Telegram Stars. Это необязательно и не заменяет подписку на канал.</p><div className="donation-options">{DONATION_OPTIONS.map((option) => <button type="button" key={option.id} disabled={!!donating} onClick={() => void support(option.id)}><span className="donation-emoji" aria-hidden="true">{option.icon}</span><strong>{option.label}</strong><span>{donating === option.id ? "Открываем…" : `⭐ ${option.stars}`}</span><small>{option.description}</small></button>)}</div>{donationMessage && <p className="modal-status" role="status">{donationMessage}</p>}<button type="button" className="modal-dismiss" onClick={() => setShowDonate(false)}>Вернуться к игре</button>
    </div></div>}
  </div>;
}
