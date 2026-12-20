"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { callEndpoint, cloudAvailable, tg } from "@/lib/telegram";

export interface Skin { id: string; name: string; stars: number; light: string; dark: string; }
interface Player { id: string; name: string; username: string; rating: number; won: number; lost: number; draw: number; skin: string; }
interface Data { profile: Player; owned: string[]; skins: Skin[]; contacts: { friends: Player[]; incoming: Player[]; outgoing: Player[] }; leaderboard: Player[]; }
type Tab = "profile" | "leaderboard" | "friends" | "skins";

export default function ProfileModal({ onClose, onSkin }: { onClose: () => void; onSkin: (skin: Skin) => void }) {
  const dialog = useRef<HTMLDivElement>(null);
  const [tab, setTab] = useState<Tab>("profile");
  const [data, setData] = useState<Data | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [target, setTarget] = useState("");
  const available = cloudAvailable();
  const load = useCallback(async () => {
    if (!available) return;
    const result = await callEndpoint<Data>("profile", { action: "state" });
    setData(result);
    const skin = result.skins.find((item) => item.id === result.profile.skin);
    if (skin) onSkin(skin);
  }, [available, onSkin]);
  useEffect(() => {
    if (!available) return;
    setBusy(true); load().catch(() => setMessage("Не удалось загрузить профиль. Проверьте соединение и попробуйте снова.")).finally(() => setBusy(false));
  }, [available, load]);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.querySelector<HTMLElement>("button")?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key !== "Tab" || !dialog.current) return;
      const controls = Array.from(dialog.current.querySelectorAll<HTMLElement>("button:not(:disabled), input:not(:disabled), a[href]"));
      if (!controls.length) return;
      const first = controls[0], last = controls[controls.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); previous?.focus(); };
  }, [onClose]);
  async function action(name: string, args: Record<string, unknown> = {}) {
    if (busy) return;
    setBusy(true); setMessage("");
    try {
      const result = await callEndpoint<Data>("profile", { action: name, ...args });
      setData(result);
      const skin = result.skins.find((item) => item.id === result.profile.skin);
      if (skin) onSkin(skin);
      if (name === "friend_request") { setTarget(""); setMessage("Запрос отправлен. Друг должен его принять."); }
    } catch (error) { setMessage(error instanceof Error ? error.message : "Не удалось выполнить действие."); }
    finally { setBusy(false); }
  }
  async function buy(skin: Skin) {
    if (busy) return;
    setBusy(true); setMessage("");
    try {
      const result = await callEndpoint<{invoiceUrl: string}>("profile", { action: "invoice", skinId: skin.id });
      const webApp = tg();
      if (!webApp?.openInvoice) { setMessage("Для покупки откройте мини-приложение в актуальной версии Telegram."); setBusy(false); return; }
      webApp.openInvoice(result.invoiceUrl, (status) => {
        setBusy(false);
        if (status === "paid") {
          setMessage("Платёж принят. Скин появится после подтверждения Telegram; при необходимости нажмите «Обновить».");
          void load().catch(() => {});
        } else if (status === "pending") setMessage("Платёж обрабатывается. Обновите профиль позже.");
        else if (status === "cancelled") setMessage("Оплата отменена.");
        else setMessage("Оплата не прошла. Попробуйте позже.");
      });
    } catch (error) { setBusy(false); setMessage(error instanceof Error ? error.message : "Не удалось открыть счёт."); }
  }
  const list = (players: Player[], kind: "friends" | "incoming" | "outgoing") => players.map((player) => <div className="profile-person" key={player.id}>
    <span className="friend-avatar" aria-hidden="true">{player.name.slice(0, 1).toUpperCase()}</span><div><strong>{player.name}</strong><small>{player.username ? `@${player.username}` : `ID ${player.id}`} · {player.rating} очков</small></div>
    {kind === "incoming" && <button type="button" disabled={busy} onClick={() => void action("friend_accept", { targetId: player.id })}>Принять</button>}
    <button type="button" disabled={busy} onClick={() => void action(kind === "incoming" ? "friend_decline" : "friend_remove", { targetId: player.id })}>{kind === "friends" ? "Удалить" : kind === "incoming" ? "Отклонить" : "Отменить"}</button>
  </div>);
  return <div className="modal-backdrop" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}><div ref={dialog} className="modal-card profile-modal" role="dialog" aria-modal="true" aria-labelledby="profile-title">
    <button type="button" className="modal-close" aria-label="Закрыть профиль" onClick={onClose}>×</button>
    <div className="modal-kicker"><span>♟</span> CHESS VS AI</div><h2 id="profile-title">Профиль игрока</h2>
    {!available ? <p className="modal-copy">Профиль, рейтинг, друзья и покупки доступны внутри Telegram Mini App. В браузере работает демо игры.</p> : <>
      <nav className="profile-tabs" aria-label="Разделы профиля">{([['profile','Профиль'],['leaderboard','Рейтинг'],['friends','Друзья'],['skins','Скины']] as const).map(([id, label]) => <button type="button" key={id} aria-pressed={tab === id} onClick={() => { setTab(id); setMessage(""); }} className={tab === id ? 'active' : ''}>{label}</button>)}</nav>
      {!data && <p className="modal-copy">{busy ? "Загружаем профиль…" : "Профиль не загружен."}</p>}
      {data && tab === "profile" && <div className="profile-content"><div className="profile-hero"><div className="profile-avatar">{data.profile.name.slice(0, 1).toUpperCase()}</div><strong>{data.profile.name}</strong><span>{data.profile.username ? `@${data.profile.username}` : `ID ${data.profile.id}`}</span><b>{data.profile.rating} <small>очков</small></b></div><div className="profile-stats"><div><b>{data.profile.won}</b><span>побед</span></div><div><b>{data.profile.lost}</b><span>поражений</span></div><div><b>{data.profile.draw}</b><span>ничьих</span></div></div><p className="profile-hint">Рейтинг: +25 за победу, −10 за поражение, ничья без изменений. Перезапуск незавершённой партии считается поражением.</p><p className="profile-hint">Ваш ID для друзей: <strong>{data.profile.id}</strong></p></div>}
      {data && tab === "leaderboard" && <div className="profile-content"><p className="profile-hint">Общий рейтинг против ЧитБота. Не является шахматным рейтингом Эло.</p>{data.leaderboard.map((p, i) => <div className="profile-person" key={p.id}><b className="profile-rank">{i + 1}</b><div><strong>{p.name}{p.id === data.profile.id ? " · вы" : ""}</strong><small>{p.won} побед</small></div><b>{p.rating}</b></div>)}{!data.leaderboard.length && <p className="profile-hint">Пока нет игроков.</p>}</div>}
      {data && tab === "friends" && <div className="profile-content"><p className="profile-hint">Передайте свой ID другу или введите его ID. Добавление происходит после подтверждения.</p><form className="friend-form" onSubmit={(e) => { e.preventDefault(); void action("friend_request", { targetId: target.trim() }); }}><input aria-label="ID друга" inputMode="numeric" placeholder="ID игрока" value={target} onChange={(e) => setTarget(e.target.value)} maxLength={16} /><button disabled={busy || !target.trim()}>Добавить</button></form><p className="profile-hint">Ваш ID: <strong>{data.profile.id}</strong></p>{data.contacts.incoming.length > 0 && <><h3>Входящие запросы</h3>{list(data.contacts.incoming, 'incoming')}</>}{data.contacts.outgoing.length > 0 && <><h3>Ожидают ответа</h3>{list(data.contacts.outgoing, 'outgoing')}</>}<h3>Друзья · {data.contacts.friends.length}</h3>{list(data.contacts.friends, 'friends')}{!data.contacts.friends.length && <p className="profile-hint">Пока никого нет — отправьте первый запрос.</p>}</div>}
      {data && tab === "skins" && <div className="profile-content"><p className="profile-hint">Скины меняют только цвет доски. Покупка в Stars не заменяет подписку на канал.</p><div className="skin-list">{data.skins.map((skin) => <div className="skin-row" key={skin.id}><div className="skin-swatch" style={{ background: `conic-gradient(${skin.dark} 0 25%, ${skin.light} 0 50%, ${skin.dark} 0 75%, ${skin.light} 0)` }} /><div><strong>{skin.name}</strong><small>{skin.stars ? `${skin.stars} ⭐` : 'Бесплатно'}</small></div>{data.profile.skin === skin.id ? <span>Выбран</span> : data.owned.includes(skin.id) ? <button disabled={busy} onClick={() => void action('equip',{skinId:skin.id})}>Выбрать</button> : <button disabled={busy} onClick={() => void buy(skin)}>Купить</button>}</div>)}</div></div>}
      {message && <p className="profile-message" role="status">{message}</p>}
      <button type="button" className="profile-refresh" disabled={busy} onClick={() => { setBusy(true); setMessage(""); void load().catch(() => setMessage("Не удалось обновить профиль.")).finally(() => setBusy(false)); }}>↻ Обновить</button>
    </>}
  </div></div>;
}
