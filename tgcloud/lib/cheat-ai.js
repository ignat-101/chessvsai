import { cheatLine, honestLine, pickLine } from "./dialogue.js";
import { VALUE, applyMove, DIAG_DIRS, ORTH_DIRS, KNIGHT_JUMPS, inCheck, isAttacked, kingIndex, legalTargets, sq, } from "./chess.js";
export const LEVEL_CHANCE = [0, 0.35, 0.65, 1];
const NAME = {
    K: "король",
    Q: "ферзь",
    R: "ладья",
    B: "слон",
    N: "конь",
    P: "пешка",
};
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function indices(board, color, skipKing = true) {
    const out = [];
    for (let i = 0; i < 64; i++) {
        const p = board[i];
        if (p && p.c === color && !(skipKing && p.t === "K"))
            out.push(i);
    }
    return out;
}
function bestByValue(board, targets) {
    const max = Math.max(...targets.map((t) => VALUE[board[t].t]));
    return pick(targets.filter((t) => VALUE[board[t].t] === max));
}
/* ---------- честный ход (по правилам) ---------- */
function honestMove(board) {
    let best = null;
    let bestScore = -Infinity;
    for (const i of indices(board, "b", false)) {
        const p = board[i];
        for (const t of legalTargets(board, i)) {
            const target = board[t];
            let s = (target ? VALUE[target.t] * 10 : 0) + Math.random() * 6;
            const nb = applyMove(board, i, t).board;
            if (nb[t].t === "Q" && p.t === "P")
                s += 8;
            if (p.t !== "K" && isAttacked(nb, t, "w"))
                s -= VALUE[p.t] * 8;
            if (inCheck(nb, "w"))
                s += 4;
            if (p.t === "P")
                s += 0.5;
            if (s > bestScore) {
                bestScore = s;
                best = { from: i, to: t };
            }
        }
    }
    return best;
}
const teleportCapture = (board, _moveNo, previous) => {
    const mine = indices(board, "b");
    const theirs = indices(board, "w");
    if (!mine.length || !theirs.length)
        return null;
    const to = bestByValue(board, theirs);
    const from = pick(mine);
    return {
        actions: [{ kind: "move", from, to }],
        cheat: "Телепортация",
        cheatCode: "teleport",
        message: cheatLine("teleport", { from: sq(from), to: sq(to), piece: NAME[board[to].t] }, previous),
    };
};
const throughPieces = (board, _moveNo, previous) => {
    const cands = [];
    for (const i of indices(board, "b", false)) {
        const p = board[i];
        const dirs = p.t === "R" ? ORTH_DIRS : p.t === "B" ? DIAG_DIRS : p.t === "Q" ? [...ORTH_DIRS, ...DIAG_DIRS] : [];
        for (const [dr, df] of dirs) {
            let r = Math.floor(i / 8) + dr;
            let f = (i % 8) + df;
            let jumped = false;
            while (r >= 0 && r < 8 && f >= 0 && f < 8) {
                const t = board[r * 8 + f];
                if (t && t.c === "w" && t.t !== "K") {
                    if (jumped)
                        cands.push({ from: i, to: r * 8 + f });
                    break;
                }
                if (t)
                    jumped = true;
                r += dr;
                f += df;
            }
        }
    }
    if (!cands.length)
        return null;
    const max = Math.max(...cands.map((c) => VALUE[board[c.to].t]));
    const m = pick(cands.filter((c) => VALUE[board[c.to].t] === max));
    return {
        actions: [{ kind: "move", from: m.from, to: m.to }],
        cheat: "Ход сквозь фигуры",
        cheatCode: "through",
        message: cheatLine("through", { from: sq(m.from), to: sq(m.to) }, previous),
    };
};
const knightLike = (board, _moveNo, previous) => {
    const cands = [];
    for (const i of indices(board, "b")) {
        const p = board[i];
        if (p.t === "N")
            continue;
        for (const [dr, df] of KNIGHT_JUMPS) {
            const r = Math.floor(i / 8) + dr;
            const f = (i % 8) + df;
            if (r < 0 || r > 7 || f < 0 || f > 7)
                continue;
            const t = board[r * 8 + f];
            if (t && t.c === "w" && t.t !== "K")
                cands.push({ from: i, to: r * 8 + f });
        }
    }
    if (!cands.length)
        return null;
    const max = Math.max(...cands.map((c) => VALUE[board[c.to].t]));
    const m = pick(cands.filter((c) => VALUE[board[c.to].t] === max));
    const name = NAME[board[m.from].t];
    return {
        actions: [{ kind: "move", from: m.from, to: m.to }],
        cheat: `Фигура «${name}» ходит конём`,
        cheatCode: "knight",
        message: cheatLine("knight", { piece: name, to: sq(m.to) }, previous),
    };
};
const doubleMove = (board, _moveNo, previous) => {
    const m1 = honestMove(board);
    if (!m1)
        return null;
    const nb = applyMove(board, m1.from, m1.to).board;
    const m2 = honestMove(nb);
    if (!m2)
        return null;
    return {
        actions: [
            { kind: "move", from: m1.from, to: m1.to },
            { kind: "move", from: m2.from, to: m2.to },
        ],
        cheat: "Два хода подряд",
        cheatCode: "double",
        message: cheatLine("double", {}, previous),
    };
};
const promoteInPlace = (board, _moveNo, previous) => {
    const pawns = indices(board, "b").filter((i) => board[i].t === "P");
    if (!pawns.length)
        return null;
    const at = Math.max(...pawns);
    return {
        actions: [{ kind: "spawn", at, piece: "Q" }],
        cheat: "Превращение посреди доски",
        cheatCode: "promote",
        message: cheatLine("promote", { at: sq(at) }, previous),
    };
};
const spawnQueen = (board, _moveNo, previous) => {
    const wk = kingIndex(board, "w");
    const empties = [];
    for (let i = 0; i < 64; i++)
        if (!board[i])
            empties.push(i);
    if (!empties.length)
        return null;
    let at;
    if (wk >= 0) {
        const dist = (i) => Math.max(Math.abs(Math.floor(i / 8) - Math.floor(wk / 8)), Math.abs((i % 8) - (wk % 8)));
        empties.sort((a, b) => dist(a) - dist(b));
        at = pick(empties.slice(0, 4));
    }
    else {
        at = pick(empties);
    }
    return {
        actions: [{ kind: "spawn", at, piece: "Q" }],
        cheat: "Второй ферзь из ниоткуда",
        cheatCode: "spawn",
        message: cheatLine("spawn", { at: sq(at) }, previous),
    };
};
const deleteWhite = (board, _moveNo, previous) => {
    const theirs = indices(board, "w");
    if (!theirs.length)
        return null;
    const at = bestByValue(board, theirs);
    const name = NAME[board[at].t];
    return {
        actions: [{ kind: "remove", at }],
        cheat: "Ваша фигура исчезла",
        cheatCode: "remove",
        message: cheatLine("remove", { piece: name, at: sq(at) }, previous),
    };
};
const grabKing = (board, _moveNo, previous) => {
    const wk = kingIndex(board, "w");
    const mine = indices(board, "b");
    if (wk < 0 || !mine.length)
        return null;
    return {
        actions: [{ kind: "move", from: pick(mine), to: wk }],
        cheat: "Взятие короля",
        cheatCode: "king",
        message: cheatLine("king", {}, previous),
    };
};
const CHEATS = [
    { fn: teleportCapture, w: () => 3 },
    { fn: throughPieces, w: () => 3 },
    { fn: knightLike, w: () => 2 },
    { fn: doubleMove, w: () => 2.5 },
    { fn: promoteInPlace, w: () => 1.5 },
    { fn: spawnQueen, w: () => 2 },
    { fn: deleteWhite, w: () => 2 },
    { fn: grabKing, w: (n, l) => (n >= 5 ? (l >= 3 ? 3 : 1.2) : 0) },
];
function tryCheats(board, moveNo, level, previous) {
    const pool = CHEATS.map((c) => ({ ...c, weight: c.w(moveNo, level) })).filter((c) => c.weight > 0);
    while (pool.length) {
        const total = pool.reduce((s, c) => s + c.weight, 0);
        let x = Math.random() * total;
        let idx = 0;
        for (; idx < pool.length; idx++) {
            x -= pool[idx].weight;
            if (x <= 0)
                break;
        }
        idx = Math.min(idx, pool.length - 1);
        const res = pool[idx].fn(board, moveNo, previous);
        if (res)
            return res;
        pool.splice(idx, 1);
    }
    return null;
}
export function computeAiMove(board, level, moveNo, previous = "") {
    const lvl = Math.max(0, Math.min(3, Math.floor(Number.isFinite(level) ? level : 2)));
    const honest = honestMove(board);
    if (!honest && lvl === 0) {
        const mate = inCheck(board, "b");
        return {
            actions: [],
            cheat: null,
            message: mate
                ? pickLine(["Ходов нет. Сдаюсь… в этот раз по-честному.", "Мне нечем ходить. Ладно, эту победу я вам отдаю.", "Мат. Даже мои правила не спасли. Реванш?"], previous)
                : pickLine(["Пат. Ходов нет, но шаха тоже нет. Ничья.", "Ничья! Я бы пошёл, если бы мог. Честно.", "Пат. Даже я не могу придумать ход из ниоткуда."], previous),
            end: mate ? "mate" : "stalemate",
        };
    }
    const wantCheat = !honest || Math.random() < LEVEL_CHANCE[lvl];
    if (wantCheat) {
        const cheat = tryCheats(board, moveNo, lvl, previous);
        if (cheat)
            return { ...cheat };
    }
    if (honest) {
        return {
            actions: [{ kind: "move", from: honest.from, to: honest.to }],
            cheat: null,
            message: honestLine({ to: sq(honest.to) }, previous),
        };
    }
    return { actions: [], cheat: null, message: pickLine(["Мне нечем ходить. Пропускаю.", "Нет ходов. Я объявляю техническую паузу.", "Ходов нет. Даже я не могу ходить в никуда."], previous) };
}
