// Лёгкий шахматный движок. Игрок ходит строго по правилам,
// а вот бот (см. cheat-ai.ts) может нарушать их как угодно.
export const FILES = "abcdefgh";
export const VALUE = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 0 };
export const sq = (i) => FILES[i % 8] + (8 - Math.floor(i / 8));
export function initialBoard() {
    const order = ["R", "N", "B", "Q", "K", "B", "N", "R"];
    const b = Array(64).fill(null);
    let id = 1;
    for (let f = 0; f < 8; f++) {
        b[f] = { c: "b", t: order[f], id: id++ };
        b[8 + f] = { c: "b", t: "P", id: id++ };
        b[48 + f] = { c: "w", t: "P", id: id++ };
        b[56 + f] = { c: "w", t: order[f], id: id++ };
    }
    return b;
}
const KN = [
    [1, 2], [2, 1], [-1, 2], [-2, 1],
    [1, -2], [2, -1], [-1, -2], [-2, -1],
];
const ORTH = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAG = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
export const KNIGHT_JUMPS = KN;
export const ORTH_DIRS = ORTH;
export const DIAG_DIRS = DIAG;
export function pseudoTargets(board, i) {
    const p = board[i];
    if (!p)
        return [];
    const r = Math.floor(i / 8);
    const f = i % 8;
    const out = [];
    const add = (rr, ff) => {
        if (rr < 0 || rr > 7 || ff < 0 || ff > 7)
            return false;
        const t = board[rr * 8 + ff];
        if (!t) {
            out.push(rr * 8 + ff);
            return true;
        }
        if (t.c !== p.c)
            out.push(rr * 8 + ff);
        return false;
    };
    const slide = (dirs) => {
        for (const [dr, df] of dirs) {
            let rr = r + dr;
            let ff = f + df;
            while (add(rr, ff)) {
                rr += dr;
                ff += df;
            }
        }
    };
    switch (p.t) {
        case "N":
            for (const [dr, df] of KN)
                add(r + dr, f + df);
            break;
        case "K":
            for (const [dr, df] of [...ORTH, ...DIAG])
                add(r + dr, f + df);
            break;
        case "R":
            slide(ORTH);
            break;
        case "B":
            slide(DIAG);
            break;
        case "Q":
            slide([...ORTH, ...DIAG]);
            break;
        case "P": {
            const d = p.c === "w" ? -1 : 1;
            const start = p.c === "w" ? 6 : 1;
            const one = r + d;
            if (one >= 0 && one < 8) {
                if (!board[one * 8 + f]) {
                    out.push(one * 8 + f);
                    const two = r + 2 * d;
                    if (r === start && !board[two * 8 + f])
                        out.push(two * 8 + f);
                }
                for (const df of [-1, 1]) {
                    const ff = f + df;
                    if (ff < 0 || ff > 7)
                        continue;
                    const t = board[one * 8 + ff];
                    if (t && t.c !== p.c)
                        out.push(one * 8 + ff);
                }
            }
            break;
        }
    }
    return out;
}
export function isAttacked(board, target, by) {
    for (let i = 0; i < 64; i++) {
        const p = board[i];
        if (!p || p.c !== by)
            continue;
        if (p.t === "P") {
            const rr = Math.floor(i / 8) + (by === "w" ? -1 : 1);
            if (rr < 0 || rr > 7)
                continue;
            for (const df of [-1, 1]) {
                const ff = (i % 8) + df;
                if (ff >= 0 && ff < 8 && rr * 8 + ff === target)
                    return true;
            }
        }
        else if (pseudoTargets(board, i).includes(target)) {
            return true;
        }
    }
    return false;
}
export function kingIndex(board, color) {
    return board.findIndex((p) => p && p.t === "K" && p.c === color);
}
export function inCheck(board, color) {
    const k = kingIndex(board, color);
    if (k < 0)
        return false;
    return isAttacked(board, k, color === "w" ? "b" : "w");
}
/** Применяет ход без проверки геометрии, но королей брать запрещено. */
export function applyMove(board, from, to, castle = { K: false, Q: false }) {
    const nb = board.slice();
    const p = nb[from];
    const captured = nb[to];
    let castled = false;
    let promoted = false;
    // King squares remain attackable for check detection, but can never be captured.
    if (!p || captured?.t === "K")
        return { board: nb, captured: null, castle, castled, promoted };
    nb[from] = null;
    let placed = p;
    if (p.t === "P" && ((p.c === "w" && to < 8) || (p.c === "b" && to >= 56))) {
        placed = { ...p, t: "Q" };
        promoted = true;
    }
    nb[to] = placed;
    if (p.t === "K" && p.c === "w" && from === 60 && (to === 62 || to === 58)) {
        castled = true;
        if (to === 62) {
            nb[61] = nb[63];
            nb[63] = null;
        }
        else {
            nb[59] = nb[56];
            nb[56] = null;
        }
    }
    const nc = { ...castle };
    if (from === 60 || to === 60) {
        nc.K = false;
        nc.Q = false;
    }
    if (from === 63 || to === 63)
        nc.K = false;
    if (from === 56 || to === 56)
        nc.Q = false;
    return { board: nb, captured, castle: nc, castled, promoted };
}
export function legalTargets(board, i, castle) {
    const p = board[i];
    if (!p)
        return [];
    const res = pseudoTargets(board, i).filter((t) => board[t]?.t !== "K" && !inCheck(applyMove(board, i, t).board, p.c));
    if (p.t === "K" && p.c === "w" && i === 60 && castle && !inCheck(board, "w")) {
        const wr = (n) => board[n]?.t === "R" && board[n]?.c === "w";
        if (castle.K && wr(63) && !board[61] && !board[62] &&
            !isAttacked(board, 61, "b") && !isAttacked(board, 62, "b")) {
            res.push(62);
        }
        if (castle.Q && wr(56) && !board[57] && !board[58] && !board[59] &&
            !isAttacked(board, 59, "b") && !isAttacked(board, 58, "b")) {
            res.push(58);
        }
    }
    return res;
}
export function hasLegalMove(board, color, castle) {
    for (let i = 0; i < 64; i++) {
        if (board[i]?.c === color && legalTargets(board, i, castle).length > 0)
            return true;
    }
    return false;
}
