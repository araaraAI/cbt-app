/* 保存形式は旧版の配列を引き継ぐ。全タブが同じ書き込みロックを使う。 */
const Records = (() => {
  'use strict';

  const KEY = 'cbt-app-v1';
  const BROKEN = KEY + '-broken-';
  const DRAFT = KEY + '-column-draft';
  const groups = ['columns', 'angers', 'acts', 'plans', 'avoids', 'moods', 'who5', 'checks', 'pains', 'moves'];
  const empty = () => Object.fromEntries(groups.map(k => [k, []]));
  const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
  const validId = v => typeof v === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(v);
  const range = (n, max) => Number.isInteger(n) && n >= 0 && n <= max;
  const timestamp = n => range(n, 8640000000000000);
  const strings = v => Array.isArray(v) && v.every(x => typeof x === 'string');
  const date = s => typeof s === 'string' && /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().startsWith(s);
  const fields = {
    columns: ['situation', 'auto', 'alt', 'evidence', 'counter', 'altMode'],
    angers: ['what', 'want', 'did', 'result', 'thought'],
    acts: ['what'],
    plans: ['what', 'when', 'skipWhy', 'from'],
    avoids: ['what', 'short', 'long', 'alt'],
    pains: ['what', 'thought', 'alt'],
    moves: ['what', 'learned']
  };
  function valid(k, r) {
    if (!object(r) || !timestamp(r.ts)) return false;
    if (k === 'moods') return range(r.v, 4);
    if (!validId(r.id)) return false;
    if ((fields[k] || []).some(f => r[f] != null && typeof r[f] !== 'string')) return false;
    switch (k) {
      case 'columns':
        return strings(r.moods) && strings(r.dist) && ['moodBefore', 'moodAfter', 'beliefAuto', 'beliefAlt'].every(f => range(r[f], 100)) && (r.beliefAutoAfter == null || range(r.beliefAutoAfter, 100)) && [r.moodLv, r.moodLvAfter].every(m => m == null || object(m) && r.moods.every(x => Object.hasOwn(m, x) && range(m[x], 100)));
      case 'angers':
        return range(r.before, 10) && range(r.after, 10) && strings(r.body) && strings(r.habits) && strings(r.under);
      case 'acts':
        return typeof r.what === 'string' && ['mastery', 'pleasure', 'mood'].every(f => range(r[f], 10)) && (r.planId == null || validId(r.planId));
      case 'plans':
        return typeof r.what === 'string' && date(r.date) && [r.done, r.skipped].every(n => n == null || timestamp(n));
      case 'avoids':
        return typeof r.what === 'string';
      case 'pains':
        return range(r.level, 10) && range(r.fear, 10) && strings(r.habits) && strings(r.feel);
      case 'moves':
        return typeof r.what === 'string' && range(r.expect, 10) && range(r.fear, 10) && (r.done == null ? r.actual == null : timestamp(r.done) && range(r.actual, 10));
      case 'who5':
        return Array.isArray(r.a) && r.a.length === 5 && r.a.every(v => range(v, 5)) && r.raw === r.a.reduce((a, b) => a + b, 0);
      case 'checks':
        return true;
      // 旧版の非表示の回答を保持
    }
    return false;
  }
  function inspect(value) {
    const data = empty();
    let damaged = !object(value) || !groups.some(k => Array.isArray(value[k]));
    if (!object(value)) return {
      data,
      damaged
    };
    for (const k of groups) {
      if (!(k in value)) continue;
      if (!Array.isArray(value[k])) {
        damaged = true;
        continue;
      }
      const ids = new Set();
      for (const row of value[k]) {
        if (!valid(k, row) || k !== 'moods' && ids.has(row.id)) {
          damaged = true;
          continue;
        }
        ids.add(row.id);
        data[k].push(row);
      }
    }
    data.guideSeen = value.guideSeen === true;
    data.epoch = validId(value.epoch) ? value.epoch : 'original';
    // 旧版で重複した完了と見送りは、対応する実績が残っていれば完了に統一。
    for (const plan of data.plans) {
      if (!plan.done || !plan.skipped) continue;
      if (data.acts.some(a => a.planned && a.ts === plan.done)) {
        plan.skipped = null;
        delete plan.skipWhy;
      } else plan.done = null;
    }
    return {
      data,
      damaged
    };
  }
  const random = n => crypto.getRandomValues(new Uint8Array(n));
  const encode = bytes => {
    let s = '';
    for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(s);
  };
  const decode = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const utf8 = new TextEncoder();
  async function derive(password, salt = encode(random(16))) {
    const base = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveKey']);
    const key = await crypto.subtle.deriveKey({
      name: 'PBKDF2',
      salt: decode(salt),
      iterations: 600000,
      hash: 'SHA-256'
    }, base, {
      name: 'AES-GCM',
      length: 256
    }, false, ['encrypt', 'decrypt']);
    return {
      key,
      salt
    };
  }
  async function pack(data, access, kind = 'records') {
    if (!access) return JSON.stringify(data);
    const iv = random(12);
    const bytes = await crypto.subtle.encrypt({
      name: 'AES-GCM',
      iv,
      additionalData: utf8.encode(kind)
    }, access.key, utf8.encode(JSON.stringify(data)));
    return JSON.stringify({
      sealed: 1,
      salt: access.salt,
      iv: encode(iv),
      cipher: encode(new Uint8Array(bytes))
    });
  }
  async function unpack(box, access, kind = 'records') {
    const bytes = await crypto.subtle.decrypt({
      name: 'AES-GCM',
      iv: decode(box.iv),
      additionalData: utf8.encode(kind)
    }, access.key, decode(box.cipher));
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  function exclusive(fn) {
    if (!navigator.locks) throw new Error('このブラウザでは安全に保存できません。HTTPSで対応ブラウザから開いてください。');
    return navigator.locks.request(KEY, fn);
  }
  function verify(raw) {
    if (localStorage.getItem(KEY) !== raw) throw new Error('別の画面で記録が変更されました。もう一度お試しください。');
  }
  function readRaw() {
    return localStorage.getItem(KEY);
  }
  async function read(access) {
    const raw = readRaw();
    let value;
    try {
      value = raw === null ? empty() : JSON.parse(raw);
    } catch {
      return {
        raw,
        damaged: true,
        data: empty()
      };
    }
    const protectedData = !!value?.sealed;
    if (protectedData) {
      if (!access || access.salt !== value.salt) return {
        raw,
        locked: true,
        salt: value.salt
      };
      value = await unpack(value, access);
    }
    return {
      raw,
      protected: protectedData,
      ...inspect(value)
    };
  }
  async function write(raw, data, access) {
    const normalized = inspect(data);
    if (normalized.damaged) throw new Error('記録の形式を確認できません。変更を保存しませんでした。');
    const next = await pack(normalized.data, access);
    verify(raw);
    localStorage.setItem(KEY, next);
    verify(next);
    return normalized.data;
  }
  function backups() {
    return Object.keys(localStorage).filter(k => k.startsWith(BROKEN));
  }
  function recover(snapshot) {
    return exclusive(async () => {
      verify(snapshot.raw);
      // 二重保存に必要な容量がない場合は元のキーを一切変更しない。
      const name = BROKEN + Date.now() + '-' + crypto.randomUUID();
      localStorage.setItem(name, snapshot.raw);
      if (localStorage.getItem(name) !== snapshot.raw) throw new Error('退避できませんでした。');
      snapshot.data.epoch = crypto.randomUUID();
      return write(snapshot.raw, snapshot.data, null);
    });
  }
  async function importFile(file, password) {
    const box = JSON.parse(await file.text());
    const value = box?.sealed === 1 ? await unpack(box, await derive(password, box.salt)) : box;
    const checked = inspect(value);
    if (checked.damaged || !['columns', 'angers', 'moods'].every(k => Array.isArray(value[k]))) throw new Error('形式が違います。');
    return checked.data;
  }
  function download(raw, name) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([raw], {
      type: 'application/json'
    }));
    a.download = name + '.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000);
  }
  function wipe(raw) {
    return exclusive(() => {
      verify(raw);
      for (const k of backups()) localStorage.removeItem(k);
      localStorage.removeItem(KEY);
      if (readRaw() !== null || backups().length) throw new Error('全削除を確認できません。');
    });
  }
  let generation = 0;
  function removePlainDraft() {
    const raw = sessionStorage.getItem(DRAFT);
    if (raw && !JSON.parse(raw).sealed) clearDraft();
  }
  function clearDraft() {
    generation++;
    sessionStorage.removeItem(DRAFT);
  }
  async function draft(col, epoch, access) {
    const ticket = ++generation;
    const raw = await pack({
      epoch,
      col
    }, access, 'draft');
    if (ticket === generation) sessionStorage.setItem(DRAFT, raw);
  }
  async function resume(epoch, access) {
    const raw = sessionStorage.getItem(DRAFT);
    if (!raw) return;
    const box = JSON.parse(raw);
    if (!!access !== !!box.sealed || access && box.salt !== access.salt) return clearDraft();
    const saved = access ? await unpack(box, access, 'draft') : box;
    const c = saved.col;
    if (saved.epoch !== epoch || !object(c) || !range(c.step, 6) || !strings(c.moods) || !strings(c.dist) || !object(c.lv) || !object(c.lvAfter) || !['moodBefore', 'moodAfter', 'beliefAuto', 'beliefAlt'].every(k => range(c[k], 100)) || !(c.beliefAutoAfter == null || range(c.beliefAutoAfter, 100)) || !Object.values(c.lv).concat(Object.values(c.lvAfter)).every(n => range(n, 100)) || !['situation', 'auto', 'alt', 'evidence', 'counter'].every(k => typeof c[k] === 'string')) return clearDraft();
    return c;
  }
  // タブ切替中だけ入力を暗号化してメモリ内に保持する。ファイルには含めない。
  function suspend(forms, access) {
    return pack(forms, access, 'forms').catch(() => null);
  }
  async function resumeForms(pending, access) {
    const raw = await pending;
    if (!raw) return;
    const box = JSON.parse(raw);
    if (box.salt === access.salt) return unpack(box, access, 'forms');
  }
  return {
    suspend,
    resumeForms,
    KEY,
    read,
    readRaw,
    write,
    exclusive,
    derive,
    empty,
    inspect,
    importFile,
    backups,
    download,
    wipe,
    recover,
    clearDraft,
    removePlainDraft,
    draft,
    resume
  };
})();
