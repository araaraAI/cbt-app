(function () {
  'use strict';

  let db = Records.empty(),
    access = null,
    snapshot = null,
    busy = false,
    ready = false;
  const wipeChannel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(Records.KEY + '-clear') : null;
  let suspended = null;
  let revision = 0,
    pendingRefresh = false,
    draftWarning = false,
    activeEntry = null;
  const hasLock = () => !!access;
  function resetForms() {
    col = newCol();
    ang = newAng();
    act = newAct();
    avDraft = newAv();
    w5 = {
      a: Array(5).fill(null),
      saved: null
    };
    skipId = skipDone = activeEntry = null;
    planDraft = {
      what: '',
      date: '',
      when: ''
    };
    pn = newPain();
    mv = newMove();
    painTab = 'log';
    moveRes = moveDone = null;
    actTab = 'log';
    histTab = 'col';
    last = null;
  }
  function forgetDraft() {
    try {
      Records.clearDraft();
    } catch {
      warnDraft();
    }
  }
  function warnDraft() {
    if (draftWarning) return;
    draftWarning = true;
    alert('このタブに下書きを保管できません。再読み込みすると未保存の入力が失われます。');
  }
  function keepDraft() {
    if (!ready || col.step >= 7 || col.saved) return;
    Records.draft(col, db.epoch, access).catch(warnDraft);
  }
  function clearObsolete() {
    const missing = (k, r) => r && !db[k].some(x => x.id === r.id);
    if (missing('columns', col.saved)) col = newCol();
    if (missing('angers', ang.saved)) ang = newAng();
    if (missing('acts', act.saved)) act = newAct();
    if (missing('avoids', avDraft.saved)) avDraft = newAv();
    if (missing('who5', w5.saved)) w5 = {
      a: Array(5).fill(null),
      saved: null
    };
    if (act.planId && !openPlans().some(p => p.id === act.planId)) {
      act.planId = null;
      act.detached = true;
    }
    if (skipId && !openPlans().some(p => p.id === skipId)) skipId = null;
    if (missing('pains', pn.saved)) pn = newPain();
    if (missing('moves', mv.saved)) mv = newMove();
    if (moveRes && !db.moves.some(m => m.id === moveRes.id && !m.done)) moveRes = null;
    if (missing('moves', moveDone)) moveDone = null;
  }
  function block(content) {
    ready = false;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    $('#tabs').innerHTML = '';
    $('nav').hidden = true;
    $('#app').innerHTML = '<div class="stack">' + content + '</div>';
  }
  function fail(error) {
    if (error.name === 'QuotaExceededError') return '保存容量が不足しています。空き容量を確保してから、もう一度お試しください。';
    if (error.name === 'SecurityError') return 'このブラウザでは保存領域を利用できません。';
    return error instanceof DOMException ? '保存データを確認できませんでした。' : error.message;
  }
  async function run(task) {
    if (busy) return false;
    busy = true;
    document.body.inert = true;
    try {
      await task();
      return true;
    } catch (e) {
      alert(fail(e));
      return false;
    } finally {
      busy = false;
      document.body.inert = false;
      if (pendingRefresh) {
        pendingRefresh = false;
        refresh();
      }
    }
  }
  // 保存先に反映した後だけ完了画面へ進む。失敗時は入力欄をそのまま残す。
  function commit(change, done, options = {}) {
    if (!ready) return;
    const epoch = db.epoch,
      at = revision;
    return run(async () => {
      const result = await Records.exclusive(async () => {
        const latest = await Records.read(access);
        if (!ready || revision !== at || latest.locked || latest.damaged || !!latest.protected !== hasLock() || latest.data.epoch !== epoch || options.exact && latest.raw !== snapshot) {
          pendingRefresh = true;
          throw new Error('別の画面で記録が変更されました。保存を中止しました。');
        }
        const next = change(latest.data) || latest.data;
        const target = 'access' in options ? options.access : access;
        if (options.access && Records.backups().length) throw new Error('退避データを確認してからロックを設定してください。');
        const saved = await Records.write(latest.raw, next, target);
        return {
          saved,
          raw: Records.readRaw(),
          target
        };
      });
      if (at !== revision) {
        pendingRefresh = true;
        return;
      }
      access = result.target;
      db = result.saved;
      snapshot = result.raw;
      clearObsolete();
      done();
    });
  }
  function lockScreen() {
    if (access && ready) {
      suspended = Records.suspend({
        epoch: db.epoch,
        actTab,
        planDraft,
        act: act.saved ? newAct() : act,
        av: avDraft.saved ? newAv() : avDraft,
        anger: ang.saved ? newAng() : ang,
        pain: pn.saved ? newPain() : pn,
        move: mv.saved ? newMove() : mv,
        painTab,
        answers: w5.saved ? null : w5.a
      }, access);
    }
    revision++;
    access = null;
    db = Records.empty();
    resetForms();
    block(`<h1>こころの記録</h1>
    <form id="unlockForm" class="stack">
    <label for="unlockPass">パスワードでロックを解除</label>
    <input type="password" id="unlockPass" autocomplete="current-password" required>
    <button class="btn mint">ロックを解除</button></form>
    <p class="small">パスワードを忘れた場合は復号できません。暗号化された記録はそのまま保存できます。</p>
    <button class="btn ghost" id="lockedExport">暗号化したまま書き出す</button>
    <button class="del" id="wipe">記録をすべて削除して初期化</button>`);
    $('#unlockForm').onsubmit = e => {
      e.preventDefault();
      const password = $('#unlockPass').value;
      $('#unlockPass').value = '';
      run(async () => {
        const at = revision;
        try {
          const key = await Records.derive(password, JSON.parse(snapshot).salt);
          const state = await Records.read(key);
          if (at !== revision || document.hidden) return;
          if (!state.protected || state.damaged || state.locked) throw new Error();
          access = key;
          await display(state, true);
        } catch {
          lockScreen();
          alert('解除できません。パスワードと保存データを確認してください。');
        }
      });
    };
    $('#lockedExport').onclick = () => Records.download(snapshot, 'cbt-locked');
    $('#wipe').onclick = wipeAll;
  }
  function wipeAll() {
    if (!confirm('このブラウザの記録、予定、回答、退避データ、下書き、ロック設定をすべて削除します。元には戻せません。よろしいですか？')) return;
    if (!ready && !confirm('記録を復元できなくなります。本当に初期化しますか？')) return;
    run(async () => {
      await Records.wipe(snapshot);
      suspended = null;
      wipeChannel?.postMessage('cleared');
      forgetDraft();
      resetForms();
      access = null;
      await display(await Records.read(null), true);
    });
  }
  function recovery(state) {
    access = null;
    db = Records.empty();
    resetForms();
    const count = Object.values(state.data).filter(Array.isArray).reduce((n, a) => n + a.length, 0);
    block(`<h1>記録を読み込めません</h1>
    <p>元のデータは変更していません。読み取れた記録は ${count} 件です。まず元データを安全な場所に保管してください。</p>
    <button id="raw" class="btn ghost">元データを書き出す</button>
    <button id="recover" class="btn mint">元データを退避して続ける</button>
    <p class="small">退避に成功した場合だけ、読み取れた記録で再開します。書き出したファイルは他の人に見られないよう保管してください。</p>
    <button class="del" id="wipe">すべて削除して初期化</button>`);
    $('#raw').onclick = () => Records.download(state.raw, 'cbt-original');
    $('#recover').onclick = () => run(async () => {
      await Records.recover(state);
      await display(await Records.read(null), true);
      alert('元のデータをこのブラウザ内に退避しました。ホームの「記録の管理」から取り出せます。');
    });
    $('#wipe').onclick = wipeAll;
  }
  async function display(state, reset) {
    snapshot = state.raw;
    if (state.locked) {
      try {
        Records.removePlainDraft();
      } catch {
        forgetDraft();
      }
      lockScreen();
      return;
    }
    if (state.damaged) {
      recovery(state);
      return;
    }
    const before = db;
    const inputs = [col, ang, act, avDraft, w5, pn, mv, moveRes];
    const wasReady = ready;
    db = state.data;
    if (reset || !ready || before.epoch !== db.epoch || !snapshot) {
      resetForms();
      if (!state.protected) access = null;
      const at = revision;
      try {
        const saved = await Records.resume(db.epoch, access);
        if (at !== revision) return;
        if (saved && saved.moods.every(x => MOODS.includes(x)) && (saved.info == null || DIST[saved.info])) col = Object.assign(newCol(), saved);
      } catch {
        forgetDraft();
        warnDraft();
      }
      if (suspended && access) {
        const forms = await Records.resumeForms(suspended, access);
        if (at !== revision || !access) return;
        if (forms && forms.epoch === db.epoch) {
          actTab = forms.actTab;
          planDraft = forms.planDraft;
          act = forms.act;
          avDraft = forms.av;
          ang = forms.anger;
          if (forms.pain) pn = forms.pain;
          if (forms.move) mv = forms.move;
          if (forms.painTab) painTab = forms.painTab;
          if (forms.answers && route() === 'who5') {
            w5.a = forms.answers;
            last = 'who5';
          }
        }
      }
      suspended = null;
    }
    clearObsolete();
    // 別タブでの保存で、入力中の文章・カーソルや呼吸タイマーを中断しない。
    const sameForm = inputs.every((form, i) => form === [col, ang, act, avDraft, w5, pn, mv, moveRes][i]);
    if (!reset && wasReady && sameForm && ['column', 'anger', 'who5', 'guide'].includes(route())) return;
    const focus = document.activeElement;
    const care = focus?.closest('#app') && focus.id && !focus.matches('input[type=password],input[type=file]') ? [focus.id, focus.selectionStart, focus.selectionEnd] : null;
    ready = true;
    $('nav').hidden = false;
    render();
    if (care && sameForm) {
      const field = document.getElementById(care[0]);
      field?.focus({
        preventScroll: true
      });
      if (field && care[1] != null) field.setSelectionRange(care[1], care[2]);
    }
  }
  async function refresh() {
    if (busy) {
      pendingRefresh = true;
      return;
    }
    const at = revision;
    try {
      const current = await Records.read(access);
      if (busy) {
        pendingRefresh = true;
        return;
      }
      if (current.raw !== Records.readRaw()) return refresh();
      if (at !== revision || ready && snapshot === current.raw) return;
      if (access && !current.protected) access = null;
      if (current.raw === null && snapshot !== null) forgetDraft();
      await display(current, false);
    } catch (e) {
      block('<h1>記録を開けません</h1><p>' + esc(fail(e)) + '</p><button class="btn ghost" id="retry">もう一度読み込む</button>');
      $('#retry').onclick = refresh;
    }
  }
  function manager() {
    const node = document.createElement('details');
    node.className = 'card stack';
    node.innerHTML = `<summary>記録の管理・ロック</summary><div class="stack" style="margin-top:16px">
    <p class="small">記録はこのブラウザだけに保存されます。ブラウザのデータを消す前や機種変更の前に、バックアップを取ってください。下書きは含みません。</p>
    <button class="btn ghost" id="export">バックアップを書き出す</button>
    <p class="small">${hasLock() ? 'ファイルも同じパスワードで暗号化されます。' : 'このまま書き出すとファイルは暗号化されません。共有端末では先にロックを設定してください。'}</p>
    <label for="backup">バックアップから復元</label>
    <input id="backup" type="file" accept=".json,application/json">
    <input type="password" autocomplete="off" id="backupPass" aria-label="ファイルのパスワード" placeholder="暗号化ファイルのパスワード">
    <button class="btn ghost" id="restore">内容を確認して復元</button>
    <h2>記録のロック</h2>
    ${hasLock() ? '<p class="small">このタブを離れるとロックします。解除するにはパスワードが必要です。</p><button class="btn mint" id="lockNow">いまロックする</button><button class="btn ghost" id="disableLock">ロック設定を解除する</button>' : '<p class="small">記録を暗号化し、タブを離れるとロックします。パスワードを忘れると復元できません。先に他のタブでこのページを閉じてください。</p><input id="pass" type="password" autocomplete="new-password" placeholder="パスワード（8文字以上）" aria-label="パスワード"><input id="repeatPass" type="password" autocomplete="new-password" placeholder="もう一度入力" aria-label="パスワードの確認"><button class="btn mint" id="enableLock">ロックを設定</button>'}
    <div id="copies" class="stack"></div></div>`;
    $('#wipe').before(node);
    $('#export').onclick = () => {
      if (!hasLock() && !confirm('すべての記録が読めるファイルを作ります。安全な場所に保管してください。')) return;
      if (snapshot !== Records.readRaw()) {
        refresh();
        return alert('別の画面で変更されました。内容を確認してもう一度書き出してください。');
      }
      Records.download(hasLock() ? snapshot : JSON.stringify(db), 'cbt-' + dstr());
    };
    $('#restore').onclick = async () => {
      const file = $('#backup').files[0],
        pass = $('#backupPass').value,
        original = snapshot,
        at = revision;
      $('#backupPass').value = '';
      if (!file) return alert('復元するファイルを選んでください。');
      let data;
      try {
        data = await Records.importFile(file, pass);
      } catch {
        return alert('バックアップを読み込めません。形式とパスワードを確認してください。');
      }
      if (!ready || revision !== at || original !== snapshot) return alert('画面が変わりました。もう一度お試しください。');
      const count = Object.values(data).filter(Array.isArray).reduce((n, a) => n + a.length, 0);
      if (!confirm(count + ' 件の記録で現在の記録と下書きを置き換えます。現在のロック設定は変わりません。先にバックアップをおすすめします。復元しますか？')) return;
      data.epoch = crypto.randomUUID();
      commit(() => data, () => {
        forgetDraft();
        resetForms();
        render();
        alert('復元しました。');
      }, {
        exact: true
      });
    };
    for (const name of Records.backups()) {
      const button = document.createElement('button');
      button.className = 'btn ghost';
      button.textContent = '退避した元データを書き出す';
      button.onclick = () => Records.download(localStorage.getItem(name), 'cbt-recovery');
      const remove = document.createElement('button');
      remove.className = 'del';
      remove.textContent = 'この退避データを削除';
      remove.onclick = () => {
        if (confirm('この退避データを完全に削除しますか？')) {
          localStorage.removeItem(name);
          button.remove();
          remove.remove();
        }
      };
      $('#copies').append(button, remove);
    }
    if (hasLock()) {
      $('#lockNow').onclick = lockScreen;
      $('#disableLock').onclick = () => {
        if (confirm('ロックを解除し、記録を暗号化せずに保存しますか？')) changeLock(null);
      };
    } else {
      $('#enableLock').onclick = async () => {
        const password = $('#pass').value,
          at = revision;
        if (password.length < 8 || password !== $('#repeatPass').value) return alert('同じパスワードを8文字以上で2回入力してください。');
        if (Records.backups().length) return alert('暗号化されていない退避データがあります。必要なら書き出してから退避データを削除してください。');
        $('#pass').value = $('#repeatPass').value = '';
        try {
          const key = await Records.derive(password);
          if (at === revision && ready && !access && !document.hidden) changeLock(key);
        } catch {
          alert('この環境ではロックを設定できません。');
        }
      };
    }
  }
  function changeLock(key) {
    commit(data => {
      data.epoch = crypto.randomUUID();
    }, () => {
      forgetDraft();
      if (col.step < 7 && (col.step || col.situation)) keepDraft();
      if (key) lockScreen();else render();
    }, {
      access: key,
      exact: true
    });
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return {
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      }[c];
    });
  }
  function nl(s) {
    return esc(s).replace(/\n/g, '<br>');
  }
  function $(s, r) {
    return (r || document).querySelector(s);
  }
  function $$(s, r) {
    return Array.prototype.slice.call((r || document).querySelectorAll(s));
  }
  function fmt(ts) {
    var d = new Date(ts);
    return (d.getFullYear() !== new Date().getFullYear() ? d.getFullYear() + '.' : '') + (d.getMonth() + 1) + '.' + ('0' + d.getDate()).slice(-2);
  }
  function pad(n) {
    return ('0' + n).slice(-2);
  }
  function dstr(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function dayLabel(ds) {
    var t = dstr(),
      tm = new Date();
    tm.setDate(tm.getDate() + 1);
    if (ds === t) return '今日';
    if (ds === dstr(tm)) return '明日';
    var p = ds.split('-');
    return (p[0] !== String(new Date().getFullYear()) ? p[0] + '.' : '') + +p[1] + '.' + p[2] + (ds < t ? '（過ぎた予定）' : '');
  }
  function openPlans() {
    return db.plans.filter(function (p) {
      return !p.done && !p.skipped;
    }).sort(function (a, b) {
      return a.date < b.date ? -1 : a.date > b.date ? 1 : a.ts - b.ts;
    });
  }
  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }
  var ICON = {
    home: '<path d="M3 11l9-7 9 7"/><path d="M5 10v10h14V10"/>',
    column: '<path d="M4 20h4L19 9l-4-4L4 16z"/>',
    anger: '<path d="M12 3c1 4 5 5.5 5 10a5 5 0 0 1-10 0c0-2.2 1-3.7 2.2-4.7.1 2 .9 3.2 2 3.4C11 8.5 10.6 6 12 3z"/>',
    act: '<circle cx="13" cy="4.5" r="1.6"/><path d="M9 21l2.5-6.5L14 17v4"/><path d="M7.5 12l2.5-4 4 1.5 2.5 3.5"/>',
    pain: '<path d="M12 3v18"/><path d="M8.5 6h7"/><path d="M7.5 10h9"/><path d="M8 14h8"/><path d="M9 18h6"/>',
    history: '<path d="M4 20V10"/><path d="M10 20V4"/><path d="M16 20v-7"/><path d="M22 20H2"/>'
  };
  function svg(name, size, color) {
    return '<svg width="' + (size || 22) + '" height="' + (size || 22) + '" viewBox="0 0 24 24" fill="none" stroke="' + (color || 'currentColor') + '" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + ICON[name] + '</svg>';
  }
  var TABS = [['home', 'ホーム'], ['column', 'コラム'], ['act', '行動'], ['anger', '怒り'], ['pain', '痛み'], ['history', '振り返り']];
  var timer = null;

  /* ---------- データ定義 ---------- */
  var STEPS = [{
    t: 'どんな場面でしたか',
    h: 'いつ・どこで・誰と・何があったか。考えや気持ちは入れず、起きた事実だけを書きます。',
    label: '状況',
    ph: '例：会議で発表しているとき、上司が途中で資料を閉じた'
  }, {
    t: 'そのとき、どんな気分でしたか',
    h: '当てはまる気分をすべて選び、選んだ気分ごとに強さを付けます。',
    range: 'moodBefore',
    rl: '気分の強さ',
    moods: true
  }, {
    t: '頭に浮かんだ考えは？',
    h: 'その瞬間に浮かんだ考えやイメージを、そのまま書きます。いちばんつらくなった考えを中心に。',
    label: '自動思考',
    ph: '例：発表がつまらなかったんだ。評価が下がった',
    range: 'beliefAuto',
    rl: 'どのくらい本当だと思うか',
    dist: true,
    tip: '「〜と思った」の形で書ける文にします。「不安」「つらい」のような一言は気分なので、2番目の欄に入ります。考えが出てこないときは、「それは自分にとって、どういう意味？」と一段掘ってみてください（例：資料を閉じられた → 発表がつまらなかった → 自分は仕事ができないと思われた）。'
  }, {
    t: 'その考えを支える事実は？',
    h: '感想や推測ではなく、確かめられる事実を挙げます。',
    label: '根拠',
    ph: '例：資料を閉じたのは、私が話している途中だった'
  }, {
    t: 'その考えに合わない事実は？',
    h: '見落としていた事実がないか、探してみます。',
    label: '反証',
    ph: '例：会議は時間が押していた。終わったあと質問をもらえた',
    q: true
  }, {
    t: 'バランスの取れた考えは？',
    h: '根拠と反証の両方をふまえて書きます。明るく考えることより、偏りの少ない見方を目指します。',
    label: '適応的思考',
    ph: '例：時間が押していたのかもしれない。評価は質問の様子も含めて判断されるはず',
    range: 'beliefAlt',
    rl: 'どのくらい本当だと思えるか',
    mode: true
  }, {
    t: 'いまの気分は？',
    h: '最初に付けた気分と、はじめの考えをどのくらい本当だと思うかを、もう一度評価します。',
    range: 'moodAfter',
    rl: 'いまの気分の強さ',
    compare: true
  }];
  var TEXTKEY = ['situation', null, 'auto', 'evidence', 'counter', 'alt', null];
  var KIND = {
    t: '自分にかける言葉は？',
    h: '親しい友人が同じことで自分を責めていたら、どんな言葉をかけるでしょうか。その言葉を、自分に向けて書きます。甘やかすのではなく、起きたことは認めたうえで支える言い方です。',
    label: '思いやりの言葉',
    ph: '例：発表のあとで不安になるのは、ちゃんとやりたかったからだと思う。反応が気になるのは誰でも同じ。今回のことだけで、自分の全部が決まるわけではない',
    rl: 'どのくらい、しっくりくるか'
  };
  var KIND_STEPS = ['つらい気持ちを、そのまま認める（「〜すべきだった」と裁かない）', 'そう感じるのも無理はない理由を考える', '自分がしたこと・できなかったことを、責めずに認める', '自分の良いところや、がんばった点にも目を向ける', '少しでも安心できる言葉で締めくくる'];
  function altLabel(m) {
    return m === 'kind' ? '思いやりの言葉' : 'バランスの取れた考え';
  }
  var MOODS = ['不安', '落ち込み', '悲しみ', '怒り', '恥ずかしさ', '罪悪感', '焦り', 'さびしさ'];
  var DIST = [['白黒思考', '「完璧か、失敗か」のように、物事を両極端で捉える'], ['一般化のしすぎ', '一度の出来事を「いつも」「すべて」に広げる'], ['心のフィルター', '良いことがあっても、悪い面だけに目が向く'], ['マイナス化', '良いことを「たまたま」「お世辞」と打ち消す'], ['心の読みすぎ', '根拠がないまま、相手が否定的に思っていると決めつける'], ['先読み', '根拠がないまま、悪い結果になると予言する'], ['拡大と過小評価', '失敗を大きく、うまくいったことを小さく見る'], ['感情的決めつけ', '「そう感じるから、事実もそうだ」と考える'], ['すべき思考', '「〜すべき」「〜ねばならない」で自分や人を縛る'], ['レッテル貼り', '一つの行動から「ダメな人間だ」と名札を貼る'], ['自己関連づけ', '自分に責任のないことまで、自分のせいだと考える']];
  var BODY = ['心臓がどきどき', '顔が熱い', '手や肩に力が入る', '声が大きくなる', '歯を食いしばる', '胃が重い'];
  var HABITS = [['わざとだと読み取る', ['わざと以外の理由は考えられますか？', '相手から見ると、どんな事情がありそうですか？']], ['〜すべき', ['「〜すべき」を「〜してほしい」に言い換えると、どう感じますか？']], ['レッテル', ['「あの人は最低」ではなく、相手の行動だけを書くと？']], ['耐えられない', ['嫌だけれど、本当に耐えられないほどでしょうか？']], ['怒らないと損', ['怒りをぶつけたら、長い目で見て何を得て、何を失いますか？']]];
  var HABIT_DEFAULT = ['1週間後にも、同じくらい大事なことだと思いますか？', '親しい人が同じことで怒っていたら、何と声をかけますか？'];
  var UNDER = ['不安', '悲しみ', '恥ずかしさ', 'さびしさ', '疲れ', '傷ついた'];
  function newCol() {
    return {
      step: 0,
      situation: '',
      moods: [],
      lv: {},
      lvAfter: {},
      moodBefore: 50,
      auto: '',
      beliefAuto: 80,
      dist: [],
      info: null,
      evidence: '',
      counter: '',
      alt: '',
      beliefAlt: 50,
      altMode: 'fact',
      moodAfter: 50,
      beliefAutoAfter: null,
      saved: false
    };
  }
  function newAng() {
    return {
      phase: 'meter',
      level: 7,
      after: null,
      tick: 0,
      what: '',
      body: [],
      thought: '',
      habits: [],
      under: [],
      want: '',
      did: '',
      result: '',
      cooled: false
    };
  }
  function newAct() {
    return {
      what: '',
      mastery: 5,
      pleasure: 5,
      mood: 5,
      planId: null,
      saved: null
    };
  }
  function newAv() {
    return {
      what: '',
      short: '',
      long: '',
      alt: '',
      saved: null
    };
  }
  var AV_FIELDS = [['what', '避けたこと・先延ばしにしたこと', '例：気が重くて、友人からの誘いに返事をしていない'], ['short', 'そのとき、何が楽になった？（短い目で）', '例：断りの文面を考えずに済んで、ほっとした'], ['long', '長い目で見ると、何を失っている？', '例：友人と会う機会が減って、ますます連絡しにくくなっている'], ['alt', '代わりにできる、小さな一歩', '例：「今回は行けないけど、また誘って」と1行だけ返す']];
  var ACT_EX = ['近所を10分歩く', '好きな曲を1曲聴く', '机の上だけ片づける', '友人に短く連絡する', '洗濯をする', '5分だけ本を読む', '外の空気を吸う', '先延ばしの用事を1つ'];
  var col = newCol(),
    ang = newAng(),
    act = newAct(),
    avDraft = newAv(),
    actTab = 'log',
    planDraft = {
      what: '',
      date: ''
    },
    histTab = 'col',
    skipId = null,
    skipDone = null;
  var WHENS = ['朝', '昼', '夕方', '夜'];
  var SKIP_WHY = [['big', '大きすぎた・面倒に感じた', '次は半分くらいの大きさにしてみましょう。「10分歩く」なら「玄関の外に出る」くらいでも大丈夫です。'], ['mood', '気分が乗らなかった', '気分が乗らない日は多いものです。次は「2分だけやって、やめてもいい」と決めて始める方法もあります。'], ['time', '時間がなかった・用事が入った', '別の日に移すか、すきま時間でできる形に変えてみましょう。'], ['forgot', '忘れていた', '時間帯を決めておくと、思い出しやすくなります。「朝ごはんのあと」のように、毎日することに続けるのも一つの方法です。'], ['other', 'ほかの事情', '']];
  function whyLabel(k) {
    var w = SKIP_WHY.filter(function (x) {
      return x[0] === k;
    })[0];
    return w ? w[1] : '';
  }
  function toggle(arr, v) {
    var i = arr.indexOf(v);
    if (i < 0) arr.push(v);else arr.splice(i, 1);
  }
  function chipHTML(list, sel, attr) {
    return list.map(function (v, i) {
      var key = typeof v === 'string' ? v : v[0];
      return '<button type="button" class="chip" data-' + attr + '="' + i + '" aria-pressed="' + (sel.indexOf(key) >= 0) + '">' + esc(key) + '</button>';
    }).join('');
  }

  /* ---------- ホーム ---------- */
  function home() {
    var d = new Date(),
      wd = 'SUN MON TUE WED THU FRI SAT'.split(' ')[d.getDay()];
    var labels = ['つらい', 'やや\nつらい', 'ふつう', 'やや\nよい', 'よい'];
    var today = db.moods.filter(function (m) {
      return new Date(m.ts).toDateString() === d.toDateString();
    }).pop();
    var recent = db.columns.map(function (c) {
      return {
        ts: c.ts,
        id: c.id,
        kind: 'col',
        title: c.situation,
        meta: 'コラム' + (c.moods.length ? ' ・ ' + (primaryMood(c.moods, c.moodLv || {}) || c.moods[0]) : ''),
        delta: c.moodBefore + '→' + c.moodAfter
      };
    }).concat(db.angers.map(function (a) {
      return {
        ts: a.ts,
        id: a.id,
        kind: 'ang',
        title: a.what,
        meta: '怒り',
        delta: a.before + '→' + a.after
      };
    })).concat(db.acts.map(function (a) {
      return {
        ts: a.ts,
        id: a.id,
        kind: 'act',
        title: a.what,
        meta: '行動 ・ 達成感 ' + a.mastery + ' ・ 楽しさ ' + a.pleasure,
        delta: ''
      };
    })).concat(db.pains.map(function (p) {
      return {
        ts: p.ts,
        id: p.id,
        kind: 'pain',
        title: p.what || p.thought,
        meta: '痛み ・ 怖さ ' + p.fear,
        delta: '痛み ' + p.level
      };
    })).sort(function (a, b) {
      return b.ts - a.ts;
    }).slice(0, 3);
    var h = '<div class="stack">' + '<div style="display:flex;align-items:flex-end;justify-content:space-between"><div><p class="eyebrow">' + wd + ' · ' + (d.getMonth() + 1) + '.' + d.getDate() + '</p><h1>今日のこころ</h1></div>' + '</div>' + '<section class="stack" style="gap:12px"><h2>いまの気分</h2><div class="seg" id="mood">' + labels.map(function (l, i) {
      return '<button type="button" data-m="' + i + '" aria-pressed="' + (today && today.v === i) + '">' + l + '</button>';
    }).join('') + '</div>' + '<p class="small" id="moodNote" style="margin:0">' + (today ? '今日は「' + labels[today.v].replace('\n', '') + '」を記録しています' : 'タップして、いまの気分に近いものを選びます') + '</p></section>' + (db.guideSeen ? '' : '<a class="card" href="#/guide" style="display:flex;align-items:center;gap:14px;border:1px solid var(--line2)"><span style="flex:1;display:flex;flex-direction:column;gap:4px"><b style="font-size:15px">はじめての方へ</b><span class="small">気分と考えのつながりと、始め方（1分）</span></span><span style="color:var(--mint);font-size:20px">→</span></a>') + '<div class="tiles"><a class="tile mint" href="#/column">' + svg('column', 26) + '<div style="display:flex;flex-direction:column;gap:6px"><b>コラムを書く</b><span>気持ちが動いた場面を7つの欄で整理</span></div></a>' + '<a class="tile amber" href="#/anger">' + svg('anger', 26, '#F0A35E') + '<div style="display:flex;flex-direction:column;gap:6px"><b>イライラ<wbr>している</b><span>まず落ち着いてから、怒りを記録</span></div></a>' + '<a class="tile sky" href="#/act">' + svg('act', 26, '#9EB7F2') + '<div style="display:flex;flex-direction:column;gap:2px"><b>小さく動く</b><span>' + function () {
      var n = openPlans().filter(function (p) {
        return p.date <= dstr();
      }).length;
      if (n) return '今日までの予定が ' + n + ' 件あります';
      var la = db.acts.length ? db.acts[db.acts.length - 1].ts : 0,
        gap = la ? Math.floor((new Date(dstr() + 'T00:00') - new Date(dstr(new Date(la)) + 'T00:00')) / 864e5) : 0;
      return gap >= 4 ? '前回の記録から ' + gap + ' 日たちました。小さな行動を1つ、どうでしょう' : 'やったことの記録と、小さな予定づくり';
    }() + '</span></div></a>' + '<a class="tile coral" href="#/pain">' + svg('pain', 26, '#F4978E') + '<div style="display:flex;flex-direction:column;gap:2px"><b>腰の痛みと付き合う</b><span>' + function () {
      var n = db.moves.filter(function (m) {
        return !m.done;
      }).length;
      return n ? '結果を書いていない動きが ' + n + ' 件あります' : '痛みや気持ち、日常の動きの記録';
    }() + '</span></div></a></div>' + (checkDue() ? '<a class="row" href="#/who5" style="border:0;padding:4px 0"><span style="flex:1;display:flex;flex-direction:column;gap:2px"><span style="font-size:14px;font-weight:700">2週間ごとの心の調子チェック（5問・1分）</span><span class="small">' + (lastW5() ? '前回から ' + Math.floor((Date.now() - lastW5().ts) / 864e5) + ' 日たちました' : 'この2週間の心の調子を、点数でふり返ります') + '</span></span><span style="color:var(--mint);font-size:20px">→</span></a>' : '') + '<section><div style="display:flex;justify-content:space-between;align-items:baseline;margin-bottom:6px"><h2>最近の記録</h2>' + (recent.length ? '<a href="#/history" class="small" style="color:var(--mint)">すべて見る</a>' : '') + '</div>' + (recent.length ? recent.map(function (r) {
      return '<a class="row" href="#/history" data-entry="' + r.id + '" data-kind="' + r.kind + '"><span style="width:8px;height:8px;border-radius:4px;background:' + (r.kind === 'col' ? 'var(--mint)' : r.kind === 'act' ? 'var(--sky)' : r.kind === 'pain' ? 'var(--coral)' : 'var(--amber)') + '"></span><span style="flex:1;display:flex;flex-direction:column;gap:2px;min-width:0"><span style="font-size:14px;line-height:1.5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(r.title || '（無題）') + '</span><span class="tiny">' + fmt(r.ts) + ' ・ ' + esc(r.meta) + '</span></span><span class="num" style="font-size:' + (r.kind === 'pain' ? 13 : 15) + 'px;color:' + (r.kind === 'col' ? 'var(--mint)' : r.kind === 'pain' ? 'var(--coral)' : 'var(--amber)') + '">' + r.delta + '</span></a>';
    }).join('') : '<div class="empty">まだ記録はありません。<br>気持ちが動いたときのコラム、やったことの記録、怒りの記録、痛みの記録から、書きやすいものを試してみてください。</div>') + '</section>' + '<section style="display:flex;flex-direction:column;gap:6px"><a href="#/guide" class="small" style="color:var(--mint);margin-bottom:6px">このアプリの考え方と使い方</a>' + sosBox(false) + '<p class="tiny" style="margin:0">このページは治療の代わりではありません。つらさが2週間以上続くときや、生活に支障が出ているときは、医療機関への相談も考えてみてください。</p><p class="tiny" style="margin:0">内容は、厚生労働省の認知療法・認知行動療法マニュアルや、行動活性化、怒りへの心理療法、セルフコンパッション（自分への思いやり）の研究などを参考に、AIの支援を受けて作成しました。誤りを含む可能性があります。</p><p class="tiny" style="margin:0">記録はこの端末のブラウザにだけ保存され、どこにも送信されません。共有の端末では他の人に見られる可能性があります。「記録の管理・ロック」でパスワードを設定できます。</p><button type="button" class="del" id="wipe">この端末の記録をすべて削除</button></section>' + '</div>';
    $('#app').innerHTML = h;
    $('#wipe').onclick = wipeAll;
    if (hasLock()) {
      const lock = document.createElement('button');
      lock.className = 'chip';
      lock.textContent = 'ロックする';
      lock.onclick = lockScreen;
      $('#app h1').parentNode.after(lock);
    }
    manager();
    $$('[data-entry]').forEach(a => a.onclick = () => {
      histTab = a.dataset.kind;
      activeEntry = a.dataset.entry;
    });
    $$('#mood button').forEach(b => b.onclick = () => {
      const v = +b.dataset.m;
      commit(d => {
        d.moods.push({
          ts: Date.now(),
          v
        });
        d.moods = d.moods.slice(-400);
      }, render);
    });
  }

  /* ---------- コラム ---------- */
  function column() {
    var s = col,
      st = STEPS[Math.min(s.step, 6)],
      done = s.step >= 7;
    if (st.mode && s.altMode === 'kind') st = Object.assign({}, st, KIND);
    if (st.compare && !s.moods.length && !s.afterTouched) s.moodAfter = s.moodBefore;
    if (st.compare && s.moods.length) s.moods.forEach(function (m) {
      if (s.lvAfter[m] == null) s.lvAfter[m] = s.lv[m];
    });
    syncLv(s);
    var pct = done ? 100 : Math.round((s.step + 1) / 7 * 100),
      bA = s.beliefAutoAfter == null ? s.beliefAuto : s.beliefAutoAfter,
      mDrop = s.moodBefore - s.moodAfter,
      bDrop = s.beliefAuto - bA;
    var h = '<div class="stack">' + '<div style="display:flex;flex-direction:column;gap:12px"><div style="display:flex;align-items:center;justify-content:space-between"><p class="eyebrow" style="color:var(--mint)">' + (done ? 'SAVED' : 'STEP 0' + (s.step + 1)) + '</p><span class="num small" style="letter-spacing:.06em">' + (done ? '完了' : s.step + 1 + ' / 7') + '</span></div><div class="bar"><i style="width:' + pct + '%;background:var(--mint)"></i></div></div>';
    if (done) {
      h += '<h1>おつかれさまでした</h1><p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">' + (s.moods.length > 1 ? 'いちばん強かった「' + esc(primaryMood(s.moods, s.lv)) + '」の強さは' : s.moods.length ? '「' + esc(s.moods[0]) + '」の強さは' : '気分の強さは') + ' <b class="num">' + s.moodBefore + '%</b> から <b class="num">' + s.moodAfter + '%</b>、はじめの考えへの確信は <b class="num">' + s.beliefAuto + '%</b> から <b class="num">' + bA + '%</b> になりました。' + (bDrop >= 10 && mDrop < 10 ? '気分はすぐには動かないことも多いものです。考えへの確信が揺らいだことが、コラムで目指している変化です。' : '数字が変わらなくても、書き出せたこと自体が練習になっています。') + '</p>' + '<div class="card" style="font-size:13px;line-height:1.8;display:flex;flex-direction:column;gap:12px">' + (s.moods.length > 1 ? '<div><span class="small">気分ごとの強さ</span><br>' + lvList(s.moods, s.lv, s.lvAfter) + '</div>' : '') + '<div><span class="small">はじめに浮かんでいた考え（確信度 ' + s.beliefAuto + '% → ' + bA + '%）</span><br>' + nl(s.auto || '（未記入）') + '</div><div><span class="small">' + altLabel(s.altMode) + '</span><br>' + nl(s.alt || '（未記入）') + '</div></div>' + (s.altMode !== 'kind' && mDrop < 10 && bDrop < 10 ? '<div style="background:#12221F;border-radius:18px;padding:16px;font-size:13px;line-height:1.8;color:#CFEDE5">頭では納得できても、気持ちはあまり楽にならない。そういうことはよくあります。次に書くときは、6番目を「思いやりの言葉で」書く方法も試せます。</div>' : '') + function () {
        var n = s.savedTs && String(s.auto || '').length >= 4 ? repeatCount(s.auto, s.savedTs) : 0;
        return n >= 2 ? '<div class="card" style="display:flex;flex-direction:column;gap:8px;border:1px solid var(--line2)"><p style="margin:0;font-size:13px;font-weight:700">よく似た考えのコラムが続いています</p><p style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">この2週間で、よく似た考えについてのコラムが、これで ' + (n + 1) + ' 枚目です。同じ心配について、安心するために何度も確かめていると、かえって心配が続きやすくなることがあります。次は、書いて確かめるより、下の「行動で確かめてみる」で小さく試したり、心配が浮かんでもそのままにして、目の前のことに注意を戻したりするほうが合うかもしれません。同じ心配が頭から離れず、生活に差し支えるときは、専門家への相談も考えてみてください。</p></div>' : '';
      }() + '<div class="card" style="display:flex;flex-direction:column;gap:12px;border:1px solid var(--skyln)"><p style="margin:0;font-size:13px;font-weight:700">行動で確かめてみる</p><p style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">書き直した考えは、実際に小さく試してみると、頭だけでなく実感として残りやすくなります。たとえば「嫌われたかも」と考えていたなら、「自分から一言送って、相手の反応を見る」のような行動です。</p><button type="button" class="btn sky" id="colPlan">確かめる行動を予定に入れる</button></div>' + '<button type="button" class="btn ghost" id="again" style="border-color:var(--mint);color:var(--mint)">もう一枚書く</button><a class="btn mint" href="#/history" data-review="col">振り返りを見る</a>';
    } else {
      h += '<div><h1 style="font-size:26px">' + st.t + '</h1><p class="lead">' + st.h + '</p></div>';
      if (st.mode) h += '<div class="tabs2" role="radiogroup" aria-label="書き方"><button type="button" role="radio" class="c" id="mFact" aria-checked="' + (s.altMode !== 'kind') + '" aria-selected="' + (s.altMode !== 'kind') + '">事実から考える</button><button type="button" role="radio" class="c" id="mKind" aria-checked="' + (s.altMode === 'kind') + '" aria-selected="' + (s.altMode === 'kind') + '">思いやりの言葉で</button></div>';
      if (st.mode && s.altMode === 'kind') h += '<div class="card"><p style="margin:0 0 8px;font-size:13px;font-weight:700">書くときの順番の例</p><ol class="plain" style="padding-left:20px">' + KIND_STEPS.map(function (t) {
        return '<li>' + esc(t) + '</li>';
      }).join('') + '</ol><p class="tiny" style="margin:10px 0 0">自分に優しい言葉を向けると、かえって落ち着かなくなったり、つらいことを思い出したりする人もいます。そのときは無理をせず、「事実から考える」に戻して大丈夫です。</p></div>';
      if (st.moods) h += '<div class="chips" id="moods">' + chipHTML(MOODS, s.moods, 'mood') + '</div><a id="angerHint" class="' + (s.moods.indexOf('怒り') >= 0 ? '' : 'hidden') + '" href="#/anger" style="display:flex;align-items:center;gap:12px;border:1px solid var(--amberln);border-radius:18px;padding:14px 16px;color:var(--ink)"><span style="flex:1;font-size:13px;line-height:1.7">怒りが強いときは、先に落ち着く時間をとってから書くほうが進めやすいかもしれません</span><span style="font-size:13px;font-weight:700;color:var(--amber)">怒りの記録へ</span></a>';
      if (st.label) h += '<div><label class="f" for="ftext" style="color:var(--sub);font-size:12px">' + st.label + '</label><textarea id="ftext" rows="5" placeholder="' + esc(st.ph) + '">' + esc(s[TEXTKEY[s.step]]) + '</textarea></div>';
      if (st.tip) h += '<p class="tiny" style="margin:-12px 0 0;font-size:12px;color:var(--sub)">' + esc(st.tip) + '</p>';
      if (st.compare) h += '<div style="background:#12221F;border-radius:18px;padding:16px;font-size:14px;line-height:1.8;color:#CFEDE5">書き始めたときの気分の強さは ' + (s.moods.length ? lvList(s.moods, s.lv) : '<b class="num">' + s.moodBefore + '%</b>') + ' でした。いまはどのくらいですか。</div>';
      if ((st.moods || st.compare) && s.moods.length) h += lvSliders(s.moods, st.compare ? s.lvAfter : s.lv);else if (st.range) h += '<div class="card"><div style="display:flex;justify-content:space-between;align-items:baseline"><label for="frange" class="small">' + st.rl + '</label><span class="num" id="rangeVal" style="font-size:30px;color:var(--mint)">' + s[st.range] + '%</span></div><input id="frange" type="range" min="0" max="100" step="5" value="' + s[st.range] + '"><div class="num tiny" style="display:flex;justify-content:space-between"><span>0</span><span>50</span><span>100</span></div></div>';
      if (st.compare) h += '<div class="card"><p class="small" style="margin:0 0 6px">はじめに浮かんでいた考え（書き始めたときの確信度 ' + s.beliefAuto + '%）</p><p style="margin:0 0 14px;font-size:14px;line-height:1.7">' + nl(s.auto || '（未記入）') + '</p><div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px"><label for="frange2" class="small">いまは、どのくらい本当だと思うか</label><span class="num" id="rangeVal2" style="font-size:30px;color:var(--mint)">' + bA + '%</span></div><input id="frange2" type="range" min="0" max="100" step="5" value="' + bA + '"><div class="num tiny" style="display:flex;justify-content:space-between"><span>0</span><span>50</span><span>100</span></div></div>';
      if (st.dist) h += '<div><p class="f" style="color:var(--sub);font-size:12px">当てはまりそうな考え方のくせ（任意）</p><div class="chips" id="dist">' + chipHTML(DIST, s.dist, 'dist') + '</div><p id="distInfo" style="margin:8px 0 0;font-size:12px;line-height:1.7;color:var(--ink2);background:var(--card);border-radius:14px;padding:12px 14px">' + (s.info == null ? 'くせの名前をタップすると、説明が出ます。当てはまらなければ選ばなくて大丈夫です。' : esc(DIST[s.info][0] + '：' + DIST[s.info][1])) + '</p></div>';
      if (st.q) h += '<div class="card"><p style="margin:0 0 8px;font-size:13px;font-weight:700">思い浮かばないときのヒント</p><ul class="plain"><li>この考えに合わない事実は、ひとつもないでしょうか</li><li>別の説明はできないでしょうか</li><li>親しい友人が同じ状況なら、何と声をかけますか</li><li>以前、似たことをどう乗り切りましたか</li><li>最悪・最良・いちばん現実的な結果は？</li></ul></div>';
      h += '<div style="display:flex;gap:10px"><button type="button" class="btn ghost" id="prev" style="flex:1"' + (s.step === 0 ? ' disabled' : '') + '>戻る</button><button type="button" class="btn mint" id="next" style="flex:2">' + (s.step === 6 ? '保存する' : '次へ') + '</button></div>' + '<div class="tiny">下書きはこのタブの再読み込み後も残ります。保存・破棄すると消えます。</div><button type="button" class="del" id="discard">下書きを破棄</button>';
    }
    h += '</div>';
    $('#app').innerHTML = h;
    if (done) {
      $('#again').onclick = function () {
        col = newCol();
        render();
      };
      $('#colPlan').onclick = function () {
        planDraft = {
          what: '',
          date: '',
          when: '',
          from: 'col'
        };
        skipDone = null;
        skipId = null;
        actTab = 'plan';
        if (act.saved) act = newAct();
        location.hash = '#/act';
      };
      return;
    }
    $('#discard').onclick = () => {
      if (confirm('このコラムの下書きを破棄しますか？')) {
        forgetDraft();
        col = newCol();
        render();
      }
    };
    var ta = $('#ftext');
    if (ta) ta.oninput = function () {
      s[TEXTKEY[s.step]] = ta.value;
    };
    if (st.mode) {
      $('#mFact').onclick = function () {
        if (s.altMode !== 'fact') {
          s.altMode = 'fact';
          render();
        }
      };
      $('#mKind').onclick = function () {
        if (s.altMode !== 'kind') {
          s.altMode = 'kind';
          render();
        }
      };
    }
    var rg = $('#frange');
    if (rg) rg.oninput = function () {
      s[st.range] = +rg.value;
      if (st.compare) s.afterTouched = true;else if (st.moods) s.afterTouched = false;
      $('#rangeVal').textContent = rg.value + '%';
    };
    var rg2 = $('#frange2');
    if (rg2) rg2.oninput = function () {
      s.beliefAutoAfter = +rg2.value;
      $('#rangeVal2').textContent = rg2.value + '%';
    };
    $$('#moods .chip').forEach(function (b) {
      b.onclick = function () {
        var v = MOODS[+b.dataset.mood];
        toggle(s.moods, v);
        syncLv(s);
        render();
      };
    });
    $$('input[data-lv]').forEach(function (r) {
      r.oninput = function () {
        var m = s.moods[+r.dataset.lv];
        if (!st.compare) delete s.lvAfter[m];
        (st.compare ? s.lvAfter : s.lv)[m] = +r.value;
        $('#lvv' + r.dataset.lv).textContent = r.value + '%';
        syncLv(s);
      };
    });
    $$('#dist .chip').forEach(function (b) {
      b.onclick = function () {
        var i = +b.dataset.dist,
          v = DIST[i][0];
        toggle(s.dist, v);
        s.info = i;
        b.setAttribute('aria-pressed', s.dist.indexOf(v) >= 0);
        $('#distInfo').textContent = DIST[i][0] + '：' + DIST[i][1];
      };
    });
    $('#prev').onclick = function () {
      s.step = Math.max(0, s.step - 1);
      render();
      window.scrollTo(0, 0);
    };
    $('#next').onclick = () => {
      if (s.step === 0 && !s.situation.trim()) {
        alert('どんな場面だったか、ひと言書いてください。');
        $('#ftext').focus();
        return;
      }
      if (s.step === 2 && !s.auto.trim()) {
        alert('そのとき浮かんだ考えを書いてください。');
        $('#ftext').focus();
        return;
      }
      if (s.step !== 6) {
        s.step++;
        render();
        window.scrollTo(0, 0);
        return;
      }
      if (!s.situation.trim() || !s.auto.trim()) {
        alert('状況と自動思考を記入してください。');
        return;
      }
      if (s.beliefAutoAfter == null) s.beliefAutoAfter = s.beliefAuto;
      syncLv(s);
      const lvB = {},
        lvA = {};
      s.moods.forEach(m => {
        lvB[m] = s.lv[m];
        lvA[m] = s.lvAfter[m];
      });
      s.savedTs = Date.now();
      const rec = {
        id: uid(),
        ts: s.savedTs,
        situation: s.situation,
        moods: s.moods.slice(),
        moodLv: s.moods.length ? lvB : null,
        moodLvAfter: s.moods.length ? lvA : null,
        moodBefore: s.moodBefore,
        auto: s.auto,
        beliefAuto: s.beliefAuto,
        dist: s.dist.slice(),
        evidence: s.evidence,
        counter: s.counter,
        alt: s.alt,
        altMode: s.altMode,
        beliefAlt: s.beliefAlt,
        moodAfter: s.moodAfter,
        beliefAutoAfter: s.beliefAutoAfter
      };
      commit(d => {
        d.columns.push(rec);
      }, () => {
        s.saved = rec;
        s.step = 7;
        forgetDraft();
        render();
        window.scrollTo(0, 0);
      });
    };
  }

  /* ---------- 行動（行動活性化） ---------- */
  function slider(id, label, val, n) {
    return '<div class="card" style="padding:14px 18px"><div style="display:flex;justify-content:space-between;align-items:baseline"><label class="f" for="' + id + '" style="margin:0"><span class="n" style="color:var(--sky)">' + n + '</span>' + label + '</label><span class="num" id="' + id + 'v" style="font-size:26px;color:var(--sky)">' + val + '</span></div><input id="' + id + '" type="range" min="0" max="10" step="1" value="' + val + '"><div class="num tiny" style="display:flex;justify-content:space-between"><span>0</span><span>5</span><span>10</span></div></div>';
  }
  function planRow(p, today, withSkip) {
    return '<div class="row" style="gap:10px"><span style="flex:1;min-width:0;font-size:14px;line-height:1.5">' + esc(p.what) + '<br><span class="tiny"' + (p.date < today ? ' style="color:var(--amber)"' : '') + '>' + dayLabel(p.date) + (p.when ? ' ・ ' + esc(p.when) : '') + '</span></span><button type="button" class="chip" data-done="' + p.id + '" style="border-color:var(--sky);color:var(--sky)">やった</button>' + (withSkip ? '<button type="button" class="chip" data-skip="' + p.id + '" style="border:0;color:var(--mute);padding:0 6px">見送る</button>' : '') + '</div>' + (withSkip && skipId === p.id ? '<div class="card" style="display:flex;flex-direction:column;gap:10px;margin:0 0 10px;padding:14px"><p class="small" style="margin:0">' + (p.date > today ? '何が邪魔になりそうですか？' : '何が邪魔をしましたか？') + '（任意）</p><div class="chips" id="skipWhy">' + SKIP_WHY.map(function (w) {
      return '<button type="button" class="chip" data-why="' + w[0] + '" aria-pressed="false">' + w[1] + '</button>';
    }).join('') + '</div><div class="tiles" style="grid-template-columns:1fr 1fr"><button type="button" class="btn ghost" id="skipCancel" style="min-height:44px;border-color:var(--skyln);color:var(--ink)">やめる</button><button type="button" class="btn sky" id="skipOk" style="min-height:44px">見送る</button></div></div>' : '');
  }
  function actView() {
    var s = act,
      isLog = actTab === 'log',
      isAv = actTab === 'avoid',
      plans = openPlans(),
      today = dstr();
    var h = '<div class="stack skyui"><div><p class="eyebrow" style="color:var(--sky)">ACTIVITY</p><h1>小さく動く</h1><p class="lead">気分が上がるのを待ってから動くのではなく、少し動くと気分があとからついてくることがあります。やったことと、そのときの手ごたえを記録して、自分に合う行動を探します。</p></div>' + '<div class="tabs2" role="tablist" aria-label="行動の記録・予定・避けたこと" style="grid-template-columns:repeat(3,minmax(0,1fr))"><button type="button" role="tab" class="s" id="tLog" aria-selected="' + isLog + '">記録する</button><button type="button" role="tab" class="s" id="tPlan" aria-selected="' + (actTab === 'plan') + '">予定' + (plans.length ? '（' + plans.length + '）' : '') + '</button><button type="button" role="tab" class="s" id="tAv" aria-selected="' + isAv + '">避けたこと</button></div>';
    if (isLog && s.saved) {
      var a = s.saved;
      h += '<div class="card" style="border-radius:24px;padding:22px;display:flex;justify-content:space-around;text-align:center"><div><span class="num" style="font-size:44px;line-height:1;color:var(--sky)">' + a.mastery + '</span><br><span class="small">達成感</span></div><div><span class="num" style="font-size:44px;line-height:1;color:var(--sky)">' + a.pleasure + '</span><br><span class="small">楽しさ</span></div><div><span class="num" style="font-size:44px;line-height:1;color:var(--sky)">' + a.mood + '</span><br><span class="small">気分</span></div></div>' + '<p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">記録しました。数字が低くても、動いたこと自体が練習になっています。記録がたまると、振り返りで「手ごたえのあった行動」が見えてきます。</p>' + '<div class="tiles" style="grid-template-columns:1fr 1fr"><button type="button" class="btn ghost" id="actAgain" style="border-color:var(--skyln);color:var(--ink)">もう一つ記録する</button><button type="button" class="btn sky" id="toPlan">次の予定を立てる</button></div>';
    } else if (isLog) {
      var due = plans.filter(function (p) {
        return p.date <= today;
      });
      if (due.length && !s.planId) h += '<section class="card" style="display:flex;flex-direction:column;gap:4px;padding:14px 18px"><h2 style="font-size:13px">今日までの予定</h2>' + due.map(function (p) {
        return planRow(p, today, false);
      }).join('') + '</section>';
      if (s.detached) h += '<p class="small">この予定はすでに完了または見送りになりました。入力内容は残っています。保存すると予定外の行動として記録されます。</p>';
      if (s.planId) h += '<p class="small" style="margin:0;color:var(--sky)">予定していた行動を記録します</p>';
      h += '<div><label class="f" for="actWhat"><span class="n" style="color:var(--sky)">01</span>何をした？</label><textarea id="actWhat" rows="2" placeholder="例：10分だけ近所を歩いた">' + esc(s.what) + '</textarea><p class="tiny" style="margin:6px 0 0">小さなことで大丈夫です。顔を洗った、返信を1通送った、も立派な行動です。</p></div>' + slider('actM', '達成感（やりとげた感じ）', s.mastery, '02') + slider('actP', '楽しさ', s.pleasure, '03') + slider('actD', 'いまの気分', s.mood, '04') + '<button type="button" class="btn sky" id="actSave">保存する</button>';
    } else if (isAv && avDraft.saved) {
      var v = avDraft.saved;
      h += '<div class="card" style="font-size:13px;line-height:1.8;display:flex;flex-direction:column;gap:12px">' + AV_FIELDS.map(function (f) {
        return v[f[0]] ? '<div><span class="small">' + esc(f[1]) + '</span><br>' + nl(v[f[0]]) + '</div>' : '';
      }).join('') + '</div>' + '<p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">書き出せました。避けたことに気づけたのは、それだけで一歩です。' + (v.alt ? '考えた一歩は、予定に入れておくと動きやすくなります。' : '') + '</p>' + '<div class="tiles" style="grid-template-columns:1fr 1fr"><button type="button" class="btn ghost" id="avAgain" style="border-color:var(--skyln);color:var(--ink)">もう一つ書く</button><button type="button" class="btn sky" id="avPlan">' + (v.alt ? '一歩を予定に入れる' : '予定を立てる') + '</button></div>';
    } else if (isAv) {
      h += '<div class="card"><p style="margin:0 0 8px;font-size:13px;font-weight:700">避けることの仕組み</p><p style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">気の重いことを避けたり先延ばしにしたりすると、その場ではほっとします。そのほっとした感じが、次も避けたくなる理由になります。自分を責めるためではなく、この仕組みに気づくために書きます。</p><p class="tiny" style="margin:10px 0 0">同じ心配ごとを頭の中でくり返し考え続けることも、動き出すのを先延ばしにする働きをしていることがあります。</p></div>' + AV_FIELDS.map(function (f, i) {
        return '<div><label class="f" for="av' + i + '"><span class="n" style="color:var(--sky)">0' + (i + 1) + '</span>' + esc(f[1]) + '</label><textarea id="av' + i + '" data-av="' + f[0] + '" rows="2" placeholder="' + esc(f[2]) + '">' + esc(avDraft[f[0]]) + '</textarea></div>';
      }).join('') + '<button type="button" class="btn sky" id="avSave">保存する</button>';
    } else {
      if (skipDone) h += '<div class="card" style="display:flex;flex-direction:column;gap:10px;border:1px solid var(--skyln)"><p style="margin:0;font-size:13px;line-height:1.8">「' + esc(skipDone.what) + '」を見送りました。' + (skipDone.why ? '理由：' + esc(whyLabel(skipDone.why)) : '') + '</p>' + ((SKIP_WHY.filter(function (x) {
        return x[0] === skipDone.why;
      })[0] || [])[2] ? '<p style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">' + SKIP_WHY.filter(function (x) {
        return x[0] === skipDone.why;
      })[0][2] + '</p>' : '<p style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">見送った予定は、次の予定を合う形にするための手がかりになります。</p>') + '<button type="button" class="btn ghost" id="skipRe" style="min-height:44px;border-color:var(--skyln);color:var(--ink)">形を変えて予定し直す</button></div>';
      h += '<div class="card"><p style="margin:0 0 8px;font-size:13px;font-weight:700">予定の立て方</p><ul class="plain"><li>5〜10分でできるくらいに、小さく具体的に。いつ・どこでやるかまで決めておくと、動きやすくなります</li><li>楽しいこと、やりとげた感じがすること、大事にしたいことにつながることを混ぜる</li><li>気分が乗らなくても、予定どおりに少しだけやってみる</li><li>避けていることへの小さな一歩も、予定にできます</li></ul></div>' + (planDraft.from === 'col' ? '<p class="small" style="margin:0;color:var(--sky);line-height:1.8">コラムで考えたことを、行動で確かめる予定です。心配していたことが本当に起きるかを、小さく試せる行動を書きます。</p>' : '') + '<div><label class="f" for="planWhat"><span class="n" style="color:var(--sky)">01</span>やること</label><input type="text" id="planWhat" value="' + esc(planDraft.what) + '" placeholder="例：近所を10分歩く"><div class="chips" id="actEx" style="margin-top:8px">' + ACT_EX.map(function (t, i) {
        return '<button type="button" class="chip" data-ex="' + i + '">' + esc(t) + '</button>';
      }).join('') + '</div></div>' + '<div><label class="f" for="planDate"><span class="n" style="color:var(--sky)">02</span>いつ</label><input type="date" id="planDate" min="' + today + '" value="' + (planDraft.date || today) + '"></div>' + '<div><p class="f"><span class="n" style="color:var(--sky)">03</span>時間帯（任意）</p><div class="chips" id="planWhen">' + WHENS.map(function (w) {
        return '<button type="button" class="chip" data-when="' + w + '" aria-pressed="' + (planDraft.when === w) + '">' + w + '</button>';
      }).join('') + '</div></div>' + '<button type="button" class="btn sky" id="planAdd">予定に入れる</button>';
      h += '<section><h2 style="margin-bottom:6px">これからの予定</h2>' + (plans.length ? plans.map(function (p) {
        return planRow(p, today, true);
      }).join('') : '<div class="empty">予定はまだありません。</div>') + '</section>';
    }
    h += '</div>';
    $('#app').innerHTML = h;
    $('#tLog').onclick = function () {
      actTab = 'log';
      skipDone = null;
      skipId = null;
      render();
    };
    $('#tPlan').onclick = function () {
      actTab = 'plan';
      if (act.saved) act = newAct();
      if (avDraft.saved) avDraft = newAv();
      render();
    };
    $('#tAv').onclick = function () {
      actTab = 'avoid';
      if (act.saved) act = newAct();
      render();
    };
    $$('[data-done]').forEach(function (b) {
      b.onclick = function () {
        var p = db.plans.filter(function (x) {
          return x.id === b.dataset.done;
        })[0];
        if (!p || p.done || p.skipped) return;
        if (!act.saved && (act.what.trim() || act.mastery !== 5 || act.pleasure !== 5 || act.mood !== 5) && !confirm('入力中の行動をこの予定に置き換えますか？ キャンセルすると入力を続けられます。')) return;
        act = newAct();
        act.what = p.what;
        act.planId = p.id;
        actTab = 'log';
        render();
        window.scrollTo(0, 0);
      };
    });
    $$('[data-skip]').forEach(function (b) {
      b.onclick = function () {
        skipId = skipId === b.dataset.skip ? null : b.dataset.skip;
        skipDone = null;
        render();
      };
    });
    if ($('#skipOk')) {
      var why = '';
      $$('#skipWhy .chip').forEach(function (c) {
        c.onclick = function () {
          why = why === c.dataset.why ? '' : c.dataset.why;
          $$('#skipWhy .chip').forEach(function (x) {
            x.setAttribute('aria-pressed', x.dataset.why === why);
          });
        };
      });
      $('#skipCancel').onclick = function () {
        skipId = null;
        render();
      };
      $('#skipOk').onclick = () => {
        const id = skipId;
        let sp;
        commit(d => {
          sp = d.plans.find(p => p.id === id);
          if (!sp || sp.done || sp.skipped) throw new Error('この予定はすでに更新されています。');
          sp.skipped = Date.now();
          if (why) sp.skipWhy = why;
        }, () => {
          skipId = null;
          skipDone = {
            what: sp.what,
            why,
            when: sp.when || ''
          };
          render();
          window.scrollTo(0, 0);
        });
      };
    }
    if ($('#skipRe')) $('#skipRe').onclick = function () {
      planDraft = {
        what: skipDone.what,
        date: '',
        when: skipDone.when
      };
      skipDone = null;
      render();
      var f = $('#planWhat');
      f.focus();
      f.scrollIntoView({
        block: 'center'
      });
    };
    if (isAv && avDraft.saved) {
      $('#avAgain').onclick = function () {
        avDraft = newAv();
        render();
      };
      $('#avPlan').onclick = function () {
        planDraft = {
          what: avDraft.saved.alt || '',
          date: ''
        };
        avDraft = newAv();
        actTab = 'plan';
        render();
        window.scrollTo(0, 0);
      };
      return;
    }
    if (isAv) {
      $$('textarea[data-av]').forEach(function (t) {
        t.oninput = function () {
          avDraft[t.dataset.av] = t.value;
        };
      });
      $('#avSave').onclick = function () {
        if (!avDraft.what.trim()) {
          alert('避けたこと・先延ばしにしたことを書いてください。');
          $('#av0').focus();
          return;
        }
        var rec = {
          id: uid(),
          ts: Date.now(),
          what: avDraft.what.trim(),
          short: avDraft.short.trim(),
          long: avDraft.long.trim(),
          alt: avDraft.alt.trim()
        };
        commit(d => {
          d.avoids.push(rec);
        }, () => {
          avDraft = newAv();
          avDraft.saved = rec;
          render();
          window.scrollTo(0, 0);
        });
      };
      return;
    }
    if (isLog && s.saved) {
      $('#actAgain').onclick = function () {
        act = newAct();
        render();
      };
      $('#toPlan').onclick = function () {
        act = newAct();
        actTab = 'plan';
        render();
      };
      return;
    }
    if (isLog) {
      var w = $('#actWhat');
      w.oninput = function () {
        s.what = w.value;
      };
      [['actM', 'mastery'], ['actP', 'pleasure'], ['actD', 'mood']].forEach(function (x) {
        var r = $('#' + x[0]);
        r.oninput = function () {
          s[x[1]] = +r.value;
          $('#' + x[0] + 'v').textContent = r.value;
        };
      });
      $('#actSave').onclick = function () {
        if (!s.what.trim()) {
          alert('何をしたかを書いてください。');
          w.focus();
          return;
        }
        var rec = {
          id: uid(),
          ts: Date.now(),
          what: s.what.trim(),
          mastery: s.mastery,
          pleasure: s.pleasure,
          mood: s.mood,
          planned: !!s.planId,
          planId: s.planId
        };
        if (s.detached && !confirm('見送りまたは完了済みの予定です。予定外の行動として保存しますか？')) return;
        commit(d => {
          if (rec.planId) {
            const plan = d.plans.find(x => x.id === rec.planId);
            if (!plan || plan.done || plan.skipped) throw new Error('この予定はすでに更新されています。');
            plan.done = rec.ts;
          }
          d.acts.push(rec);
        }, () => {
          act = newAct();
          act.saved = rec;
          render();
          window.scrollTo(0, 0);
        });
      };
    } else {
      var pw = $('#planWhat'),
        pd = $('#planDate');
      pw.oninput = function () {
        planDraft.what = pw.value;
      };
      pd.onchange = function () {
        planDraft.date = pd.value;
      };
      $$('#planWhen .chip').forEach(function (c) {
        c.onclick = function () {
          planDraft.when = planDraft.when === c.dataset.when ? '' : c.dataset.when;
          $$('#planWhen .chip').forEach(function (x) {
            x.setAttribute('aria-pressed', x.dataset.when === planDraft.when);
          });
        };
      });
      $$('#actEx .chip').forEach(function (b) {
        b.onclick = function () {
          pw.value = planDraft.what = ACT_EX[+b.dataset.ex];
        };
      });
      $('#planAdd').onclick = function () {
        var t = pw.value.trim();
        if (!t) {
          alert('やることを書いてください。');
          pw.focus();
          return;
        }
        var np = {
          id: uid(),
          ts: Date.now(),
          what: t,
          date: pd.value || dstr(),
          done: null,
          skipped: null
        };
        if (planDraft.when) np.when = planDraft.when;
        if (planDraft.from) np.from = planDraft.from;
        if (!pd.reportValidity()) return;
        commit(d => {
          d.plans.push(np);
        }, () => {
          skipDone = null;
          planDraft = {
            what: '',
            date: '',
            when: ''
          };
          render();
        });
      };
    }
  }

  /* ---------- 怒り ---------- */
  function levelLabel(v) {
    return v <= 3 ? 'おだやか' : v <= 6 ? 'イライラしている' : v <= 8 ? '強い怒り' : '爆発しそう';
  }
  function meterAdvice(v) {
    return v >= 7 ? '強い怒りのときは、書くより先に体の高ぶりを下げるほうが落ち着きやすいとされています。まず5回、ゆっくり呼吸してみませんか。' : '数字は直感で大丈夫です。落ち着く時間をとってからでも、すぐ記録してもかまいません。';
  }
  function anger() {
    var s = ang,
      h = '<div class="stack amberui">';
    if (s.phase === 'meter') {
      h += '<div><p class="eyebrow" style="color:var(--amber)">ANGER METER</p><h1>いま、どのくらい？</h1></div>' + '<div class="card" style="border-radius:24px;padding:24px 20px;display:flex;flex-direction:column;align-items:center;gap:6px"><span class="num" id="lv" style="font-size:104px;line-height:1;font-weight:500;color:var(--amber)">' + s.level + '</span><span id="lvl" style="font-size:14px;font-weight:500;color:var(--ink2)">' + levelLabel(s.level) + '</span>' + '<label for="meter" class="hidden">怒りの強さ（0〜10）</label><input id="meter" type="range" min="0" max="10" step="1" value="' + s.level + '" aria-label="怒りの強さ（0〜10）" style="margin-top:14px"><div class="num tiny" style="width:100%;display:flex;justify-content:space-between"><span>0</span><span>5</span><span>10</span></div></div>' + '<p class="lead" id="adv" style="margin:0">' + meterAdvice(s.level) + '</p>' + '<div style="display:flex;flex-direction:column;gap:10px"><button type="button" class="btn amber" id="cool">落ち着く時間をとる</button><button type="button" class="btn ghost" id="tolog">もう落ち着いている。記録する</button></div>' + '<p class="small" style="margin:0;line-height:1.8">手が出そう、物を壊しそうなときは、何よりも先に、その場を離れてください。</p>' + sosBox(false);
    } else if (s.phase === 'cool') {
      h += '<div><p class="eyebrow" style="color:var(--amber)">COOL DOWN</p><h1>吐く息を、長く</h1></div>' + '<div style="height:260px;display:flex;align-items:center;justify-content:center;position:relative"><div class="breath" aria-hidden="true"></div><div style="position:absolute;display:flex;flex-direction:column;align-items:center;gap:2px"><span id="bt" aria-live="polite" style="font-size:18px;font-weight:700">吸って</span><span class="num" id="bc" style="font-size:40px;font-weight:500;color:var(--amber)">4</span></div></div>' + '<p class="num" style="margin:0;text-align:center;font-size:13px;letter-spacing:.08em;color:var(--sub)">BREATHS <span id="bn">0</span> / 5</p>' + '<div><p class="row" style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">すぐに言い返さず、まず間を置きます。</p><p class="row" style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">足の裏が床についている感覚や、周りの音に注意を向けてみます。気持ちが「いま、ここ」に戻りやすくなります。</p><p class="row" style="margin:0;font-size:13px;line-height:1.8;color:var(--ink2)">その場を離れられるなら、離れて大丈夫です。「少し頭を冷やしてくる」と伝えておくと、戻りやすくなります。</p></div>' + '<button type="button" class="btn amber" id="tolog">落ち着いてきた。記録する</button>';
    } else if (s.phase === 'log') {
      var after = s.after == null ? s.level : s.after;
      h += '<div><p class="eyebrow" style="color:var(--amber)">ANGER LOG</p><h1>怒りを書き出す</h1><p class="lead">ぶつけるためではなく、観察するために書きます。</p></div>' + '<div><label class="f" for="a1"><span class="n">01</span>何があった？</label><textarea id="a1" data-k="what" rows="3" placeholder="例：電車で後ろから強く押された">' + esc(s.what) + '</textarea></div>' + '<div><p class="f"><span class="n">02</span>体のサイン</p><div class="chips" id="body">' + chipHTML(BODY, s.body, 'b') + '</div></div>' + '<div><label class="f" for="a2"><span class="n">03</span>頭に浮かんだ考え</label><textarea id="a2" data-k="thought" rows="3" placeholder="例：わざと押したに違いない。謝りもしないなんてありえない">' + esc(s.thought) + '</textarea></div>' + '<div><p class="f"><span class="n">04</span>怒りのくせ（当てはまれば）</p><div class="chips" id="habits">' + chipHTML(HABITS, s.habits, 'h') + '</div><div class="card" style="margin-top:10px"><p class="eyebrow" style="font-size:11px;margin-bottom:8px">ASK YOURSELF</p><div id="qs"></div></div></div>' + '<div><p class="f"><span class="n">05</span>怒りの下にある気持ち（任意）</p><div class="chips" id="under">' + chipHTML(UNDER, s.under, 'u') + '</div></div>' + '<div><label class="f" for="a3"><span class="n">06</span>本当はどうしたかった？</label><textarea id="a3" data-k="want" rows="2" placeholder="例：落ち着いて、少し距離をとってほしいと伝えたかった">' + esc(s.want) + '</textarea></div>' + '<div><label class="f" for="a4"><span class="n">07</span>実際には、どうした？（任意）</label><textarea id="a4" data-k="did" rows="2" placeholder="例：舌打ちして、にらみ返した。まだ何もしていなければ、空けておいて大丈夫です">' + esc(s.did) + '</textarea></div>' + '<div><label class="f" for="a5"><span class="n">08</span>その結果、どうなった？（任意）</label><textarea id="a5" data-k="result" rows="2" placeholder="例：相手は気づかず、自分だけ一日いらいらしていた">' + esc(s.result) + '</textarea><p class="tiny" style="margin:6px 0 0">相手との関係、自分の気分、あとから振り返ってどう思うか。その行動が、長い目で見て自分にとって得だったか、損だったかも考えてみてください。</p></div>' + '<div class="card"><div style="display:flex;justify-content:space-between;align-items:baseline"><label class="f" for="after" style="margin:0"><span class="n">09</span>いまの怒り</label><span class="num" style="font-size:30px;color:var(--amber)">' + s.level + '→<span id="av">' + after + '</span></span></div><input id="after" type="range" min="0" max="10" step="1" value="' + after + '"></div>' + '<button type="button" class="btn amber" id="saveA">保存する</button>';
    } else {
      h += '<div><p class="eyebrow" style="color:var(--amber)">SAVED</p><h1>記録しました</h1></div>' + '<div class="card" style="border-radius:24px;padding:24px;display:flex;flex-direction:column;align-items:center;gap:6px"><span class="num" style="font-size:64px;line-height:1;font-weight:500;color:var(--amber)">' + s.level + '→' + s.after + '</span><span class="small">怒りメーター</span></div>' + '<p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">怒りの強さと、そのときの様子を記録しました。数字が下がらなくても、観察できたこと自体が練習になっています。</p>' + '<div class="tiles" style="grid-template-columns:1fr 1fr"><a class="btn ghost" href="#/history" data-review="ang" style="border-color:var(--amberln);color:var(--ink)">振り返りを見る</a><a class="btn amber" href="#/home">ホームへ</a></div>' + '<button type="button" class="btn ghost" id="againA" style="border:0;color:var(--sub)">もう一度記録する</button>';
    }
    h += '</div>';
    $('#app').innerHTML = h;
    if (s.phase === 'meter') {
      var m = $('#meter');
      m.oninput = function () {
        s.level = +m.value;
        $('#lv').textContent = m.value;
        $('#lvl').textContent = levelLabel(s.level);
        $('#adv').textContent = meterAdvice(s.level);
      };
      $('#cool').onclick = function () {
        s.phase = 'cool';
        s.tick = 0;
        s.cooled = true;
        render();
      };
      $('#tolog').onclick = function () {
        s.phase = 'log';
        render();
      };
    }
    if (s.phase === 'cool') {
      $('#tolog').onclick = function () {
        s.phase = 'log';
        render();
      };
      function tick() {
        const finished = s.tick >= 50,
          t = s.tick % 10;
        $('#bt').textContent = finished ? 'おつかれさまでした' : t < 4 ? '吸って' : '吐いて';
        $('#bc').textContent = finished ? '' : String(t < 4 ? 4 - t : 10 - t);
        $('#bn').textContent = Math.min(5, Math.floor(s.tick / 10));
        if (finished) {
          clearInterval(timer);
          timer = null;
          $('.breath').classList.add('done');
        }
      }
      if (s.tick < 50) timer = setInterval(() => {
        s.tick++;
        tick();
      }, 1000);
      tick();
    }
    if (s.phase === 'log') {
      $$('textarea[data-k]').forEach(function (t) {
        t.oninput = function () {
          s[t.dataset.k] = t.value;
        };
      });
      function bind(sel, list, key) {
        $$(sel + ' .chip').forEach(function (b) {
          b.onclick = function () {
            var it = list[+b.dataset[Object.keys(b.dataset)[0]]],
              v = typeof it === 'string' ? it : it[0];
            toggle(s[key], v);
            b.setAttribute('aria-pressed', s[key].indexOf(v) >= 0);
            if (key === 'habits') qs();
          };
        });
      }
      function qs() {
        var q = [];
        HABITS.forEach(function (x) {
          if (s.habits.indexOf(x[0]) >= 0) q = q.concat(x[1]);
        });
        if (!q.length) q = HABIT_DEFAULT;
        $('#qs').innerHTML = q.map(function (t) {
          return '<p style="margin:0 0 6px;font-size:14px;line-height:1.7">' + esc(t) + '</p>';
        }).join('');
      }
      bind('#body', BODY, 'body');
      bind('#habits', HABITS, 'habits');
      bind('#under', UNDER, 'under');
      qs();
      var a = $('#after');
      a.oninput = function () {
        s.after = +a.value;
        $('#av').textContent = a.value;
      };
      $('#saveA').onclick = function () {
        if (s.after == null) s.after = s.level;
        const rec = {
          id: uid(),
          ts: Date.now(),
          before: s.level,
          after: s.after,
          what: s.what,
          body: s.body.slice(),
          thought: s.thought,
          habits: s.habits.slice(),
          under: s.under.slice(),
          want: s.want,
          did: s.did,
          result: s.result,
          cooled: s.cooled
        };
        commit(d => {
          d.angers.push(rec);
        }, () => {
          s.saved = rec;
          s.phase = 'done';
          render();
          window.scrollTo(0, 0);
        });
      };
    }
    if (s.phase === 'done') $('#againA').onclick = function () {
      ang = newAng();
      render();
    };
  }

  /* ---------- 痛み（D-019） ---------- */
  var PAIN_HABITS = [['体が壊れている', ['長引く痛みでは、痛みの強さと、体の傷み具合は一致しないことが多いとされています。医師からは、どう説明されましたか？', 'その説明と、いま浮かんでいる考えは同じですか？']], ['動くと悪くなる', ['前に同じ動きをしたとき、実際にはどうなりましたか？', '痛みが強くなったとき、どのくらいで元に戻りましたか？']], ['ずっと治らない', ['この1週間で、痛みが少し軽かった日や時間帯はありましたか？', 'そのとき、何をしていましたか？']], ['耐えられない', ['痛いけれど、これまで何とかやり過ごせたときは、何が助けになりましたか？']], ['何もできない', ['痛みがあっても、今日できたことは何でしたか？', '全部でなくても、できそうな小さな部分はありますか？']]];
  var PAIN_DEFAULT = ['いまの痛みは、朝や昨日と比べてどうですか？', '親しい人が同じ痛みで同じことを考えていたら、何と声をかけますか？'];
  var PAIN_FEEL = ['不安', '落ち込み', 'イライラ', '焦り', 'あきらめ', '恥ずかしさ'];
  var MOVE_EX = ['着替え', '移動', '食事', '家事', '仕事', '入浴'];
  function newPain() {
    return {
      level: 5,
      fear: 5,
      what: '',
      thought: '',
      alt: '',
      habits: [],
      feel: [],
      saved: null
    };
  }
  function newMove() {
    return {
      what: '',
      expect: 5,
      fear: 5,
      saved: null
    };
  }
  var pn = newPain(),
    mv = newMove(),
    painTab = 'log',
    moveRes = null,
    moveDone = null;
  function painLabel(v) {
    return v === 0 ? '痛みなし' : v <= 3 ? '軽い' : v <= 6 ? 'つらい' : v <= 8 ? '強い' : 'とても強い';
  }
  function painFlags(open) {
    return '<section class="card" id="painEmergency" style="padding:14px 18px;border:1px solid var(--coralln);font-size:14px;line-height:1.7">' +
      '<strong style="color:var(--coral)">今すぐ救急受診が必要なサイン</strong>' +
      '<p style="margin:6px 0">腰痛とともに、急に尿や便が出にくい・もれる、股や肛門の周りの感覚が鈍い、両脚のしびれや脱力、胸の痛み、突然の激痛がある場合や、大きな事故の後は、記録や運動を中止し、すぐに救急外来へ。日本で救急車を呼ぶときは119番です。</p>' +
      '<p style="margin:0">発熱、急な悪化、新しい脚のしびれや脱力があれば、速やかに受診してください。</p></section>' +
      '<details class="card" id="painFlags"' + (open ? ' open' : '') + ' style="padding:14px 18px;font-size:14px;line-height:1.7">' +
      '<summary style="cursor:pointer;font-weight:700">そのほかの受診・相談の目安</summary>' +
      '<p>安静時も続く痛み、いつもと違う痛み、けがの後の痛み、原因不明の体重減少、背骨の変形があるときも、早めに医療機関へ。</p>' +
      '<p>未受診の方は先に医師に相談してください。発症時の年齢、がんや感染症の既往、ステロイド治療、栄養状態なども診察の参考になります。この一覧だけで安全性は判断できません。</p>' +
      '<p class="tiny">参考　日本整形外科学会「腰痛」、腰痛診療ガイドライン2019、英国NHS「Back pain」、消防庁の救急案内</p></details>';
  }
  function painSlider(id, label, val, n, words) {
    return '<div class="card" style="padding:14px 18px"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:10px"><label class="f" for="' + id + '" style="margin:0"><span class="n" style="color:var(--coral)">' + n + '</span>' + label + '</label><span style="display:flex;align-items:baseline;gap:8px;white-space:nowrap">' + (words ? '<span class="small" id="' + id + 'w">' + painLabel(val) + '</span>' : '') + '<span class="num" id="' + id + 'v" style="font-size:26px;color:var(--coral)">' + val + '</span></span></div><input id="' + id + '" type="range" min="0" max="10" step="1" value="' + val + '"><div class="num tiny" style="display:flex;justify-content:space-between"><span>0</span><span>5</span><span>10</span></div></div>';
  }
  function actualPainField(value) {
    return '<div class="card"><label class="f" for="mAct">01　実際の痛みは？</label>' +
      '<select id="mAct" required style="width:100%;padding:12px;font-size:16px;color:var(--ink);background:var(--card2);border:1px solid var(--line2);border-radius:10px">' +
      '<option value="">0〜10から選択</option>' + Array.from({length: 11}, function (_, i) {
        return '<option value="' + i + '"' + (value === i ? ' selected' : '') + '>' + i + '　' + painLabel(i) + '</option>';
      }).join('') + '</select></div>';
  }
  function painView() {
    var s = pn,
      open = db.moves.filter(function (m) {
        return !m.done;
      }).sort(function (a, b) {
        return a.ts - b.ts;
      }),
      h = '<div class="stack coralui"><div><p class="eyebrow" style="color:var(--coral)">PAIN</p><h1>長引く腰の痛み</h1><p class="lead">3か月以上続く腰の痛みや日常の動きを振り返る記録です。診断や治療の代わりにはなりません。</p></div>' + painFlags(!db.pains.length && !db.moves.length) + '<div class="tabs2" role="tablist" aria-label="痛みの記録・動きの記録・仕組み" style="grid-template-columns:repeat(3,minmax(0,1fr))"><button type="button" role="tab" class="p" id="pLog" aria-selected="' + (painTab === 'log') + '">記録する</button><button type="button" role="tab" class="p" id="pMove" aria-selected="' + (painTab === 'move') + '">動きの記録' + (open.length ? '（' + open.length + '）' : '') + '</button><button type="button" role="tab" class="p" id="pLearn" aria-selected="' + (painTab === 'learn') + '">仕組み</button></div>';
    if (painTab === 'log' && s.saved) {
      var r = s.saved;
      h += '<div class="card" style="border-radius:24px;padding:22px;display:flex;justify-content:space-around;text-align:center"><div><span class="num" style="font-size:44px;line-height:1;color:var(--coral)">' + r.level + '</span><br><span class="small">痛み</span></div><div><span class="num" style="font-size:44px;line-height:1;color:var(--coral)">' + r.fear + '</span><br><span class="small">動くことへの怖さ</span></div></div>' + '<p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">記録しました。痛みが強いときや悪化したときは動作を中止し、医療機関に相談してください。記録のために動く必要はありません。</p>' + '<div class="tiles" style="grid-template-columns:1fr 1fr"><button type="button" class="btn ghost" id="painAgain" style="border-color:var(--coralln);color:var(--ink)">もう一つ記録する</button><button type="button" class="btn coral" id="toMove">動きの記録へ</button></div><a class="btn ghost" href="#/history" data-review="pain" style="border:0;color:var(--sub)">振り返りを見る</a>';
    } else if (painTab === 'log') {
      h += painSlider('pLv', 'いまの痛みの強さ', s.level, '01', true) + '<div><label class="f" for="p1"><span class="n" style="color:var(--coral)">02</span>どんな場面？</label><textarea id="p1" data-k="what" rows="2" placeholder="例：朝、靴下をはこうとして前にかがんだとき">' + esc(s.what) + '</textarea></div>' + '<div><label class="f" for="p2"><span class="n" style="color:var(--coral)">03</span>痛みについて浮かんだ考え</label><textarea id="p2" data-k="thought" rows="3" placeholder="例：また腰を痛めた。このままだと歩けなくなるかもしれない">' + esc(s.thought) + '</textarea></div>' + '<div><p class="f"><span class="n" style="color:var(--coral)">04</span>考えのくせ（当てはまれば）</p><div class="chips" id="pHabits">' + chipHTML(PAIN_HABITS, s.habits, 'h') + '</div><div class="card" style="margin-top:10px"><p class="eyebrow" style="font-size:11px;margin-bottom:8px">ASK YOURSELF</p><div id="pqs"></div></div></div>' + '<div><p class="f"><span class="n" style="color:var(--coral)">05</span>そのときの気持ち（任意）</p><div class="chips" id="pFeel">' + chipHTML(PAIN_FEEL, s.feel, 'f') + '</div></div>' + '<div><label class="f" for="p3"><span class="n" style="color:var(--coral)">06</span>別の見方（任意）</label><textarea id="p3" data-k="alt" rows="2" placeholder="例：かがむと痛むけれど、前も2週間ほどで落ち着いた。痛みがあっても、歩くことはできている">' + esc(s.alt) + '</textarea></div>' + painSlider('pFear', 'いま、動くことがどのくらい怖い？', s.fear, '07', false) + '<button type="button" class="btn coral" id="painSave">保存する</button>';
    } else if (painTab === 'move' && moveDone) {
      var d = moveDone;
      h += '<div class="card" style="border-radius:24px;padding:22px;display:flex;flex-direction:column;align-items:center;gap:6px"><span class="num" style="font-size:56px;line-height:1;font-weight:500;color:var(--coral)">' + d.expect + '→' + d.actual + '</span><span class="small">予想した痛み → 実際の痛み</span></div><p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">動きの記録を保存しました。予想との差だけで安全かどうかはわかりません。痛みが強いときや悪化したときは動作を中止し、医療機関に相談してください。上の救急のサインがある場合はすぐに救急受診してください。</p><div class="tiles" style="grid-template-columns:1fr 1fr"><button type="button" class="btn ghost" id="moveBack" style="border-color:var(--coralln);color:var(--ink)">一覧に戻る</button><a class="btn coral" href="#/history" data-review="pain">振り返りを見る</a></div>';
    } else if (painTab === 'move' && moveRes) {
      h += '<div class="card" style="display:flex;flex-direction:column;gap:6px"><span class="small">記録した動き</span><p style="margin:0;font-size:15px;line-height:1.6;font-weight:500">' + esc(moveRes.what) + '</p><span class="small">動く前の予想：痛み <b class="num">' + moveRes.expect + '</b> ・ 怖さ <b class="num">' + moveRes.fear + '</b></span></div>' + actualPainField(moveRes.actual) + '<div><label class="f" for="mLearn"><span class="n" style="color:var(--coral)">02</span>やってみて気づいたこと（任意）</label><textarea id="mLearn" rows="2" placeholder="例：着替えの途中で痛みが変わった">' + esc(moveRes.learned) + '</textarea></div><div style="display:flex;gap:10px"><button type="button" class="btn ghost" id="resCancel" style="flex:1">戻る</button><button type="button" class="btn coral" id="resSave" style="flex:2">結果を保存</button></div>';
    } else if (painTab === 'move') {
      if (mv.saved) h += '<p class="small" style="margin:0;color:var(--coral);line-height:1.8">「' + esc(mv.saved.what) + '」の予想を記録しました。実際に行った場合だけ「結果を書く」で記録できます。</p>';
      h += '<div class="card"><p style="margin:0 0 8px;font-size:13px;font-weight:700">日常の動きを振り返る</p><p class="small">普段の生活で予定している動きについて、痛みの予想を残せます。行わなくても構いません。</p><ul class="plain" style="margin-top:8px"><li>医師から止められた動きや、痛みを確かめるための無理な動作は避けてください。</li><li>痛みが強いときや悪化したとき、しびれが出たときは中止し、医療機関に相談してください。上の救急のサインがあればすぐに救急受診を。</li></ul></div>' + '<div><label class="f" for="mWhat"><span class="n" style="color:var(--coral)">01</span>日常の動き</label><input type="text" id="mWhat" value="' + esc(mv.what) + '" placeholder="例：朝の着替え"><div class="chips" id="moveEx" style="margin-top:8px">' + MOVE_EX.map(function (t, i) {
        return '<button type="button" class="chip" data-ex="' + i + '">' + esc(t) + '</button>';
      }).join('') + '</div></div>' + painSlider('mExp', 'どのくらい痛くなりそう？', mv.expect, '02', true) + painSlider('mFear', 'どのくらい怖い？', mv.fear, '03', false) + '<button type="button" class="btn coral" id="movePlan">予想を保存</button>';
      h += '<section><h2 style="margin-bottom:6px">予想を記録した動き</h2>' + (open.length ? open.map(function (m) {
        return '<div class="row" style="gap:10px"><span style="flex:1;min-width:0;font-size:14px;line-height:1.5">' + esc(m.what) + '<br><span class="tiny">' + fmt(m.ts) + ' ・ 予想 ' + m.expect + '</span></span><button type="button" class="chip" data-res="' + m.id + '" style="border-color:var(--coral);color:var(--coral);white-space:nowrap">結果を書く</button></div>';
      }).join('') : '<div class="empty">まだありません。</div>') + '</section>';
    } else {
      h += '<section class="card stack" style="gap:10px"><h2>1. 痛みは「警報」</h2><p class="small" style="margin:0;line-height:1.8">痛みは、脳が「体が危ないかもしれない」と判断したときに鳴らす警報です。痛みが長引くと、この警報の感度が上がりすぎて、小さな刺激でも鳴りやすくなることがあります。トーストの煙で鳴ってしまう火災報知器のようなものです。</p><p class="small" style="margin:0;line-height:1.8">そのため、長引く痛みでは、痛みの強さと体の傷み具合が一致しないことが多いとされています。痛みにはさまざまな原因があります。この説明でけがや病気を除外することはできません。</p></section>' + '<section class="card stack" style="gap:10px"><h2>2. 痛みと怖さの関係</h2><p class="small" style="margin:0;line-height:1.8">痛みが怖くて動かない → 体がこわばり、弱くなる → 気分も沈む → さらに痛みに敏感になる。この流れが、痛みを長引かせる一因と考えられています。かばおうとして腰を固めたり、息を止めて動いたりすることも、かえって負担になることがあります。</p></section>' + '<section class="card stack" style="gap:10px"><h2>3. 流れをほどく3つの入口</h2><ul class="small" style="margin:0;padding-left:1.2em;line-height:1.9"><li><b>考えから</b>: 痛みについて浮かぶ考えを書き出し、別の見方を探す（記録する）</li><li><b>動きから</b>: 普段の動きに伴う痛みを振り返る（動きの記録）</li><li><b>続けることから</b>: 体を動かす習慣を続ける。慢性腰痛の診療ガイドラインでは運動療法が選択肢の一つです。自分に合う動きや量は医師や理学療法士に相談してください</li></ul><a class="small" href="#/act" style="color:var(--sky)">小さく動く へ →</a></section>' + '<section class="card stack" style="gap:10px"><h2>4. 気をつけること</h2><ul class="small" style="margin:0;padding-left:1.2em;line-height:1.9"><li>このページは、腰痛の診断や治療の代わりではありません</li><li>上の救急のサインがあるときは、すぐに救急受診してください</li><li>新しい強い痛みや、いつもと違う痛みが出たときも、医療機関に相談してください</li><li>痛みの感じ方には、睡眠や気分、ストレスも関わります。コラムや毎日の気分の記録も使えます</li></ul></section>' + '<p class="tiny" style="margin:0">内容は、腰痛診療ガイドライン2019、WHOの慢性腰痛ガイドライン（2023年）、痛みの神経科学教育、認知機能療法（CFT）、痛みの再処理療法（PRT）、恐怖回避の研究などを参考に、AIの支援を受けて作成しました。誤りを含む可能性があります。</p>';
    }
    h += '</div>';
    $('#app').innerHTML = h;
    $('#pLog').onclick = function () {
      painTab = 'log';
      render();
    };
    $('#pMove').onclick = function () {
      painTab = 'move';
      if (pn.saved) pn = newPain();
      render();
    };
    $('#pLearn').onclick = function () {
      painTab = 'learn';
      if (pn.saved) pn = newPain();
      render();
    };
    function bindSlider(id, obj, key, words) {
      var r = $('#' + id);
      if (!r) return;
      r.oninput = function () {
        obj[key] = +r.value;
        $('#' + id + 'v').textContent = r.value;
        if (words) $('#' + id + 'w').textContent = painLabel(+r.value);
      };
    }
    if (painTab === 'log' && s.saved) {
      $('#painAgain').onclick = function () {
        pn = newPain();
        render();
      };
      $('#toMove').onclick = function () {
        pn = newPain();
        painTab = 'move';
        render();
        window.scrollTo(0, 0);
      };
    } else if (painTab === 'log') {
      bindSlider('pLv', s, 'level', true);
      bindSlider('pFear', s, 'fear', false);
      $$('textarea[data-k]').forEach(function (t) {
        t.oninput = function () {
          s[t.dataset.k] = t.value;
        };
      });
      var pqs = function () {
        var q = [];
        PAIN_HABITS.forEach(function (x) {
          if (s.habits.indexOf(x[0]) >= 0) q = q.concat(x[1]);
        });
        if (!q.length) q = PAIN_DEFAULT;
        $('#pqs').innerHTML = q.map(function (t) {
          return '<p style="margin:0 0 6px;font-size:14px;line-height:1.7">' + esc(t) + '</p>';
        }).join('');
      };
      $$('#pHabits .chip').forEach(function (b) {
        b.onclick = function () {
          var v = PAIN_HABITS[+b.dataset.h][0];
          toggle(s.habits, v);
          b.setAttribute('aria-pressed', s.habits.indexOf(v) >= 0);
          pqs();
        };
      });
      $$('#pFeel .chip').forEach(function (b) {
        b.onclick = function () {
          var v = PAIN_FEEL[+b.dataset.f];
          toggle(s.feel, v);
          b.setAttribute('aria-pressed', s.feel.indexOf(v) >= 0);
        };
      });
      pqs();
      $('#painSave').onclick = function () {
        if (!s.what.trim() && !s.thought.trim()) {
          alert('場面か、浮かんだ考えのどちらかを書いてください。');
          $('#p1').focus();
          return;
        }
        const rec = {
          id: uid(),
          ts: Date.now(),
          level: s.level,
          fear: s.fear,
          what: s.what.trim(),
          thought: s.thought.trim(),
          alt: s.alt.trim(),
          habits: s.habits.slice(),
          feel: s.feel.slice()
        };
        commit(d => {
          d.pains.push(rec);
        }, () => {
          pn = newPain();
          pn.saved = rec;
          render();
          window.scrollTo(0, 0);
        });
      };
    } else if (painTab === 'move' && moveDone) {
      $('#moveBack').onclick = function () {
        moveDone = null;
        render();
      };
    } else if (painTab === 'move' && moveRes) {
      $('#mAct').onchange = function () {
        moveRes.actual = this.value === '' ? null : Number(this.value);
      };
      $('#mLearn').oninput = function () {
        moveRes.learned = $('#mLearn').value;
      };
      $('#resCancel').onclick = function () {
        moveRes = null;
        render();
      };
      $('#resSave').onclick = () => {
        if (moveRes.actual === null) {
          alert('実際の痛みを選んでください。');
          $('#mAct').focus();
          return;
        }
        const id = moveRes.id,
          actual = moveRes.actual,
          learned = moveRes.learned.trim();
        let done;
        commit(d => {
          done = d.moves.find(m => m.id === id);
          if (!done || done.done) throw new Error('この記録はすでに更新されています。');
          done.done = Date.now();
          done.actual = actual;
          if (learned) done.learned = learned;
        }, () => {
          moveRes = null;
          moveDone = Object.assign({}, done);
          render();
          window.scrollTo(0, 0);
        });
      };
    } else if (painTab === 'move') {
      var w = $('#mWhat');
      w.oninput = function () {
        mv.what = w.value;
      };
      $$('#moveEx .chip').forEach(function (b) {
        b.onclick = function () {
          w.value = mv.what = MOVE_EX[+b.dataset.ex];
        };
      });
      bindSlider('mExp', mv, 'expect', true);
      bindSlider('mFear', mv, 'fear', false);
      $('#movePlan').onclick = function () {
        var t = w.value.trim();
        if (!t) {
          alert('日常の動きを書いてください。');
          w.focus();
          return;
        }
        const rec = {
          id: uid(),
          ts: Date.now(),
          what: t,
          expect: mv.expect,
          fear: mv.fear,
          done: null,
          actual: null
        };
        commit(d => {
          d.moves.push(rec);
        }, () => {
          mv = newMove();
          mv.saved = rec;
          render();
        });
      };
      $$('[data-res]').forEach(function (b) {
        b.onclick = function () {
          var m = db.moves.filter(function (x) {
            return x.id === b.dataset.res;
          })[0];
          if (!m || m.done) return;
          moveRes = {
            id: m.id,
            what: m.what,
            expect: m.expect,
            fear: m.fear,
            actual: null,
            learned: ''
          };
          mv.saved = null;
          render();
          window.scrollTo(0, 0);
        };
      });
    }
  }
  function painHistory() {
    var h = '';
    if (!db.pains.length && !db.moves.length) return '<div class="empty">まだ痛みの記録はありません。<br><a href="#/pain" style="color:var(--coral)">痛みを記録する →</a></div>';
    if (db.pains.length) {
      var last = db.pains.slice(-7);
      h += '<section class="card" style="display:flex;flex-direction:column;gap:14px"><h2 style="font-size:13px">痛みの強さ（直近' + last.length + '回）</h2><div class="chart">' + last.map(function (p) {
        return '<div><div class="pair"><i style="height:' + Math.max(p.level * 11, 3) + 'px;background:var(--coral)"></i><i style="height:' + Math.max(p.fear * 11, 3) + 'px;background:var(--coralln)"></i></div><span class="num tiny">' + fmt(p.ts) + '</span></div>';
      }).join('') + '</div><span class="tiny" style="display:flex;gap:10px"><span style="display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:var(--coral)"></span>痛み</span><span style="display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:var(--coralln)"></span>動くことへの怖さ</span></span><p class="tiny" style="margin:0">痛みは日によって上下するものです。1回ごとの数字より、何週間かの流れを見てください。</p></section>';
    }
    var done = db.moves.filter(function (m) {
      return m.done;
    });
    if (done.length) {
      var lighter = done.filter(function (m) {
        return m.actual < m.expect;
      }).length;
      h += '<p class="small" style="margin:0">記録した動き <b class="num" style="color:var(--coral)">' + done.length + '</b> 回のうち、予想より痛みが軽かったのは <b class="num" style="color:var(--coral)">' + lighter + '</b> 回</p>';
    }
    h += db.pains.slice().reverse().map(function (p) {
      return '<details class="entry" id="entry-' + p.id + '"><summary><span style="display:flex;justify-content:space-between;align-items:baseline"><span class="tiny">' + fmt(p.ts) + (p.habits.length ? ' ・ ' + esc(p.habits.join('・')) : '') + '</span><span class="num" style="font-size:13px;color:var(--coral)">痛み ' + p.level + ' ・ 怖さ ' + p.fear + '</span></span><span style="font-size:15px;line-height:1.5;font-weight:500">' + esc(p.what || p.thought || '（無題）') + '</span></summary><div class="body">' + (p.what ? '<div><span class="k">場面</span>' + nl(p.what) + '</div>' : '') + '<div><span class="k">浮かんだ考え</span>' + nl(p.thought || '—') + '</div>' + (p.feel.length ? '<div><span class="k">気持ち</span>' + esc(p.feel.join(' ・ ')) + '</div>' : '') + (p.alt ? '<div><span class="k">別の見方</span>' + nl(p.alt) + '</div>' : '') + '<button type="button" class="del" data-del="pains:' + p.id + '">この記録を削除</button></div></details>';
    }).join('');
    if (db.moves.length) h += '<section style="display:flex;flex-direction:column;gap:10px"><h2 style="font-size:13px">記録した動き</h2>' + db.moves.slice().reverse().map(function (m) {
      return '<details class="entry" id="entry-' + m.id + '"><summary><span style="display:flex;justify-content:space-between;align-items:baseline"><span class="tiny">' + fmt(m.ts) + (m.done ? '' : ' ・ 結果の記録なし') + '</span><span class="num" style="font-size:13px;color:var(--coral)">' + (m.done ? '予想 ' + m.expect + ' → 実際 ' + m.actual : '予想 ' + m.expect) + '</span></span><span style="font-size:15px;line-height:1.5;font-weight:500">' + esc(m.what) + '</span></summary><div class="body"><div><span class="k">動く前の怖さ</span>' + m.fear + ' / 10</div>' + (m.learned ? '<div><span class="k">気づいたこと</span>' + nl(m.learned) + '</div>' : '') + '<button type="button" class="del" data-del="moves:' + m.id + '">この記録を削除</button></div></details>';
    }).join('') + '</section>';
    return h;
  }

  /* ---------- 振り返り ---------- */
  function moodChart() {
    if (!db.moods.length) return '';
    var byDay = {};
    db.moods.forEach(function (m) {
      byDay[dstr(new Date(m.ts))] = m.v;
    });
    var days = [];
    for (var i = 13; i >= 0; i--) {
      var d = new Date();
      d.setDate(d.getDate() - i);
      days.push(d);
    }
    var n = days.filter(function (d) {
      return byDay[dstr(d)] != null;
    }).length;
    return '<section class="card" style="display:flex;flex-direction:column;gap:12px"><div style="display:flex;justify-content:space-between;align-items:baseline"><h2 style="font-size:13px">毎日の気分（直近2週間）</h2><span class="tiny">記録 ' + n + ' 日</span></div>' + '<div style="display:flex;gap:8px"><div class="tiny" style="display:flex;flex-direction:column;justify-content:space-between;height:84px;font-size:10px;line-height:1;white-space:nowrap"><span>よい</span><span>つらい</span></div>' + '<div style="flex:1;display:grid;grid-template-columns:repeat(14,minmax(0,1fr));gap:3px;align-items:end">' + days.map(function (d) {
      var v = byDay[dstr(d)];
      return '<div style="display:flex;flex-direction:column;align-items:center;gap:4px"><div style="height:84px;width:100%;display:flex;align-items:flex-end;justify-content:center">' + (v == null ? '<i style="display:block;width:4px;height:4px;border-radius:2px;background:var(--line2)"></i>' : '<i title="' + ['つらい', 'ややつらい', 'ふつう', 'ややよい', 'よい'][v] + '" style="display:block;width:70%;max-width:12px;height:' + (12 + v * 18) + 'px;border-radius:3px;background:var(--mint);opacity:' + (.45 + v * .13) + '"></i>') + '</div><span class="num" style="font-size:9px;color:var(--mute)">' + d.getDate() + '</span></div>';
    }).join('') + '</div></div>' + '<p class="tiny" style="margin:0">ホームで付けた気分です。日によって上下するのは自然なことです。「つらい」の日が2週間以上続くときは、医療機関への相談も考えてみてください。</p></section>';
  }
  function history() {
    var isC = histTab === 'col',
      isA = histTab === 'act',
      isP = histTab === 'pain';
    var h = '<div class="stack"><div><p class="eyebrow">REVIEW</p><h1>振り返り</h1></div>' + moodChart() + who5List() + '<div class="tabs2" role="tablist" aria-label="記録の種類" style="grid-template-columns:repeat(2,minmax(0,1fr))"><button type="button" role="tab" class="c" id="tc" aria-selected="' + isC + '">コラム（' + db.columns.length + '）</button><button type="button" role="tab" class="s" id="tv" aria-selected="' + isA + '">行動（' + (db.acts.length + db.avoids.length) + '）</button><button type="button" role="tab" class="a" id="ta" aria-selected="' + (!isC && !isA && !isP) + '">怒り（' + db.angers.length + '）</button><button type="button" role="tab" class="p" id="tp" aria-selected="' + isP + '">痛み（' + (db.pains.length + db.moves.length) + '）</button></div>';
    if (isC) {
      if (!db.columns.length) h += '<div class="empty">まだコラムはありません。<br><a href="#/column">コラムを書く →</a></div>';else {
        h += '<div style="display:flex;gap:16px" class="tiny"><span style="display:flex;align-items:center;gap:6px"><span style="width:14px;height:3px;background:#3A464C"></span>書く前</span><span style="display:flex;align-items:center;gap:6px"><span style="width:14px;height:3px;background:var(--mint)"></span>書いた後</span></div>';
        h += db.columns.slice().reverse().map(function (c) {
          return '<details class="entry" id="entry-' + c.id + '"><summary><span style="display:flex;justify-content:space-between;align-items:baseline"><span class="tiny">' + fmt(c.ts) + (c.moods.length ? ' ・ ' + esc(c.moods.join('・')) : '') + '</span><span class="num" style="font-size:15px;color:var(--mint)">' + c.moodBefore + '→' + c.moodAfter + '</span></span><span style="font-size:15px;line-height:1.5;font-weight:500">' + esc(c.situation || '（無題）') + '</span><span class="bar"><i style="width:' + c.moodBefore + '%;background:#3A464C"></i></span><span class="bar"><i style="width:' + c.moodAfter + '%;background:var(--mint)"></i></span></summary>' + '<div class="body">' + (c.moodLv ? '<div><span class="k">気分ごとの強さ</span>' + lvList(c.moods, c.moodLv, c.moodLvAfter) + '</div>' : '') + '<div><span class="k">はじめの考え（確信度 ' + c.beliefAuto + '%' + (c.beliefAutoAfter != null ? ' → ' + c.beliefAutoAfter + '%' : '') + '）</span>' + nl(c.auto || '—') + '</div>' + (c.dist.length ? '<div><span class="k">考え方のくせ</span>' + esc(c.dist.join(' ・ ')) + '</div>' : '') + '<div><span class="k">根拠</span>' + nl(c.evidence || '—') + '</div><div><span class="k">反証</span>' + nl(c.counter || '—') + '</div><div><span class="k">' + altLabel(c.altMode) + '（' + (c.altMode === 'kind' ? 'しっくり度' : '確信度') + ' ' + c.beliefAlt + '%）</span>' + nl(c.alt || '—') + '</div><button type="button" class="del" data-del="columns:' + c.id + '">この記録を削除</button></div></details>';
        }).join('');
      }
    } else if (isA) {
      if (!db.acts.length && !db.avoids.length && !db.plans.some(p => p.skipped || p.done)) h += '<div class="empty">まだ行動の記録はありません。<br><a href="#/act" style="color:var(--sky)">やったことを記録する →</a></div>';else if (db.acts.length) {
        var now = Date.now(),
          W = 7 * 864e5,
          wk = function (a, b) {
            return db.acts.filter(function (x) {
              return now - x.ts >= a && now - x.ts < b;
            });
          },
          w1 = wk(0, W),
          w0 = wk(W, 2 * W),
          avg = function (l) {
            return l.length ? String(Math.round(l.reduce(function (t, x) {
              return t + x.mood;
            }, 0) / l.length * 10) / 10) : '—';
          };
        h += '<section class="card" style="display:flex;flex-direction:column;gap:10px"><h2 style="font-size:13px">この1週間</h2><div style="display:flex;justify-content:space-around;text-align:center"><div><span class="num" style="font-size:30px;line-height:1.1;color:var(--sky)">' + w1.length + '</span><br><span class="tiny">記録した行動<br>（その前の週 ' + w0.length + '）</span></div><div><span class="num" style="font-size:30px;line-height:1.1;color:var(--sky)">' + avg(w1) + '</span><br><span class="tiny">平均の気分<br>（その前の週 ' + avg(w0) + '）</span></div></div><p class="tiny" style="margin:0">行動の練習の効果は、時間がたつと弱まりやすいと報告されています。記録が減ってきたら、手ごたえのあった行動をもう一度予定に入れてみてください。</p></section>';
        var grp = Object.create(null);
        db.acts.forEach(function (a) {
          var k = a.what;
          if (!grp[k]) grp[k] = {
            n: 0,
            m: 0,
            p: 0
          };
          grp[k].n++;
          grp[k].m += a.mastery;
          grp[k].p += a.pleasure;
        });
        var best = Object.keys(grp).map(function (k) {
          var g = grp[k];
          return {
            k: k,
            n: g.n,
            m: g.m / g.n,
            p: g.p / g.n
          };
        }).sort(function (a, b) {
          return b.m + b.p - (a.m + a.p) || b.n - a.n;
        }).slice(0, 3);
        h += '<section class="card" style="display:flex;flex-direction:column;gap:4px"><h2 style="font-size:13px">手ごたえのあった行動</h2><p class="tiny" style="margin:0 0 4px">達成感と楽しさの合計が高い順。次の予定を立てるときの手がかりになります。</p>' + best.map(function (b) {
          return '<div class="row" style="gap:10px"><span style="flex:1;min-width:0;font-size:14px;line-height:1.5">' + esc(b.k) + (b.n > 1 ? '<span class="tiny">（' + b.n + '回）</span>' : '') + '<br><span class="num tiny" style="color:var(--sky);font-size:12px">達成感 ' + Math.round(b.m * 10) / 10 + ' ・ 楽しさ ' + Math.round(b.p * 10) / 10 + '</span></span><button type="button" class="chip" data-replan="' + esc(b.k) + '" style="border-color:var(--sky);color:var(--sky);white-space:nowrap">また予定に</button></div>';
        }).join('') + '</section>';
        h += db.acts.slice().reverse().map(function (a) {
          return '<details class="entry" id="entry-' + a.id + '"><summary><span style="display:flex;justify-content:space-between;align-items:baseline"><span class="tiny">' + fmt(a.ts) + (a.planned ? ' ・ 予定していた行動' : '') + '</span><span class="num" style="font-size:13px;color:var(--sky)">気分 ' + a.mood + '</span></span><span style="font-size:15px;line-height:1.5;font-weight:500">' + esc(a.what) + '</span></summary>' + '<div class="body"><div><span class="k">達成感</span>' + a.mastery + ' / 10</div><div><span class="k">楽しさ</span>' + a.pleasure + ' / 10</div><div><span class="k">いまの気分</span>' + a.mood + ' / 10</div><button type="button" class="del" data-del="acts:' + a.id + '">この記録を削除</button></div></details>';
        }).join('');
      }
      var planned = db.plans.filter(function (x) {
          return x.done;
        }).length,
        skipped = db.plans.filter(function (x) {
          return x.skipped;
        }).length;
      if (planned || skipped) {
        var wc = Object.create(null);
        db.plans.forEach(function (x) {
          if (x.skipped && x.skipWhy) wc[x.skipWhy] = (wc[x.skipWhy] || 0) + 1;
        });
        var wl = SKIP_WHY.filter(function (w) {
          return wc[w[0]];
        }).map(function (w) {
          return w[1] + ' ' + wc[w[0]];
        });
        h += '<p class="small" style="margin:0">予定どおりにできた行動 <b class="num" style="color:var(--sky)">' + planned + '</b> 件 ・ 見送った予定 <b class="num">' + skipped + '</b> 件</p>' + (wl.length ? '<p class="tiny" style="margin:0">見送った理由：' + wl.join('、') + '</p>' : '');
      }
      if (db.avoids.length) h += '<section style="display:flex;flex-direction:column;gap:10px"><h2 style="font-size:13px">避けたことの記録</h2>' + db.avoids.slice().reverse().map(function (v) {
        return '<details class="entry"><summary><span class="tiny">' + fmt(v.ts) + (v.alt ? ' ・ 代わりの一歩あり' : '') + '</span><span style="font-size:15px;line-height:1.5;font-weight:500">' + esc(v.what) + '</span></summary><div class="body">' + AV_FIELDS.slice(1).map(function (f) {
          return '<div><span class="k">' + esc(f[1]) + '</span>' + nl(v[f[0]] || '—') + '</div>';
        }).join('') + '<button type="button" class="del" data-del="avoids:' + v.id + '">この記録を削除</button></div></details>';
      }).join('') + '</section>';
    } else if (isP) {
      h += painHistory();
    } else {
      if (!db.angers.length) h += '<div class="empty">まだ怒りの記録はありません。<br><a href="#/anger" style="color:var(--amber)">怒りを記録する →</a></div>';else {
        var last = db.angers.slice(-7);
        h += '<section class="card" style="display:flex;flex-direction:column;gap:14px"><div style="display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap"><h2 style="font-size:13px">怒りメーター（直近' + last.length + '回）</h2><span class="tiny" style="display:flex;gap:10px"><span style="display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:#5A4330"></span>記録前</span><span style="display:flex;align-items:center;gap:4px"><span style="width:8px;height:8px;border-radius:2px;background:var(--amber)"></span>記録後</span></span></div>' + '<div class="chart" style="grid-template-columns:repeat(7,minmax(0,1fr))">' + last.map(function (a) {
          return '<div><div class="pair"><i style="height:' + a.before * 11 + 'px;background:#5A4330"></i><i style="height:' + a.after * 11 + 'px;background:var(--amber)"></i></div><span class="num tiny">' + fmt(a.ts) + '</span></div>';
        }).join('') + '</div></section>';
        var cnt = Object.create(null);
        db.angers.forEach(function (a) {
          a.habits.forEach(function (x) {
            cnt[x] = (cnt[x] || 0) + 1;
          });
        });
        var top = Object.keys(cnt).sort(function (a, b) {
          return cnt[b] - cnt[a];
        }).slice(0, 3);
        if (top.length) h += '<section><h2 style="font-size:13px;margin-bottom:10px">よく出た怒りのくせ</h2><div class="chips">' + top.map(function (k) {
          return '<span class="chip" style="display:inline-flex;align-items:center;border-color:var(--amberln);color:var(--ink)">' + esc(k) + '<span class="num" style="margin-left:8px;color:var(--amber)">' + cnt[k] + '</span></span>';
        }).join('') + '</div></section>';
        h += db.angers.slice().reverse().map(function (a) {
          return '<details class="entry" id="entry-' + a.id + '"><summary><span style="display:flex;justify-content:space-between;align-items:baseline"><span class="tiny">' + fmt(a.ts) + (a.cooled ? ' ・ 呼吸 → 記録' : '') + '</span><span class="num" style="font-size:15px;color:var(--amber)">' + a.before + '→' + a.after + '</span></span><span style="font-size:15px;line-height:1.5;font-weight:500">' + esc(a.what || '（無題）') + '</span></summary>' + '<div class="body">' + (a.body.length ? '<div><span class="k">体のサイン</span>' + esc(a.body.join(' ・ ')) + '</div>' : '') + '<div><span class="k">頭に浮かんだ考え</span>' + nl(a.thought || '—') + '</div>' + (a.habits.length ? '<div><span class="k">怒りのくせ</span>' + esc(a.habits.join(' ・ ')) + '</div>' : '') + (a.under.length ? '<div><span class="k">下にある気持ち</span>' + esc(a.under.join(' ・ ')) + '</div>' : '') + '<div><span class="k">本当はどうしたかった</span>' + nl(a.want || '—') + '</div>' + (a.did ? '<div><span class="k">実際にしたこと</span>' + nl(a.did) + '</div>' : '') + (a.result ? '<div><span class="k">その結果</span>' + nl(a.result) + '</div>' : '') + '<button type="button" class="del" data-del="angers:' + a.id + '">この記録を削除</button></div></details>';
        }).join('');
      }
    }
    h += '</div>';
    $('#app').innerHTML = h;
    $('#tc').onclick = function () {
      histTab = 'col';
      render();
    };
    $('#tv').onclick = function () {
      histTab = 'act';
      render();
    };
    $('#ta').onclick = function () {
      histTab = 'ang';
      render();
    };
    $('#tp').onclick = function () {
      histTab = 'pain';
      render();
    };
    $$('[data-replan]').forEach(function (b) {
      b.onclick = function () {
        planDraft = {
          what: b.dataset.replan,
          date: ''
        };
        actTab = 'plan';
        if (act.saved) act = newAct();
        location.hash = '#/act';
      };
    });
    $$('[data-del]').forEach(b => b.onclick = () => {
      const [group, id] = b.dataset.del.split(':');
      const row = db[group].find(x => x.id === id);
      if (!row) return;
      const linked = group === 'acts' && row.planned;
      if (!confirm('この記録を削除します。' + (linked ? '対応する予定は未完了に戻ります。' : '') + '元に戻せません。よろしいですか？')) return;
      commit(d => {
        d[group] = d[group].filter(x => x.id !== id);
        if (linked) {
          const plan = d.plans.find(x => row.planId ? x.id === row.planId : x.done === row.ts);
          if (plan && plan.done === row.ts) plan.done = null;
        }
      }, render);
    });
    if (activeEntry) {
      const entry = document.getElementById('entry-' + activeEntry);
      activeEntry = null;
      if (entry) {
        entry.open = true;
        entry.scrollIntoView({
          block: 'start'
        });
      }
    }
  }

  /* ---------- 危ないとき（D-013） ---------- */
  function sosBox(open, lead) {
    return '<details class="card"' + (open ? ' open' : '') + ' style="padding:14px 18px;border:1px solid var(--line2)"><summary style="cursor:pointer;font-size:13px;font-weight:700;color:var(--ink2)">いま、とても危ないと感じるとき</summary><div style="display:flex;flex-direction:column;gap:8px;margin-top:10px;font-size:13px;line-height:1.8;color:var(--ink2)">' + (lead ? '<p style="margin:0">' + lead + '</p>' : '') + '<p style="margin:0">死にたい気持ちが強いとき、自分や誰かを傷つけてしまいそうなときは、記録より先に、人の助けを借りてください。一人で抱えなくて大丈夫です。</p>' + '<ul style="margin:0;padding-left:1.2em"><li>命の危険・けがのとき: <a href="tel:119" style="color:var(--mint)">119</a>（救急）、<a href="tel:110" style="color:var(--mint)">110</a>（警察）</li><li>#いのちSOS <a href="tel:0120061338" style="color:var(--mint)">0120-061-338</a>（24時間・無料）</li><li>よりそいホットライン <a href="tel:0120279338" style="color:var(--mint)">0120-279-338</a>（24時間・無料。福島県からは <a href="tel:0120279226" style="color:var(--mint)">0120-279-226</a>）</li></ul>' + '<a href="https://www.mhlw.go.jp/mamorouyokokoro/" target="_blank" rel="noopener" style="color:var(--mint)">ほかの相談先・SNS相談を探す（厚生労働省 まもろうよ こころ）→</a>' + '<p class="tiny" style="margin:0">番号と受付時間は、2026年12月13日に公式サイトで確認しました。変わることがあります。</p></div></details>';
  }

  /* ---------- 同じ考えのくり返し（D-013） ---------- */
  function bigr(t) {
    t = String(t || '').replace(/[\s、。，．,.!！?？「」『』（）()・…ー〜]/g, '');
    var o = {};
    for (var i = 0; i < t.length - 1; i++) o[t.substr(i, 2)] = 1;
    return o;
  }
  function sim(a, b) {
    var A = bigr(a),
      B = bigr(b),
      n = 0,
      na = 0,
      nb = 0,
      k;
    for (k in A) {
      na++;
      if (B[k]) n++;
    }
    for (k in B) nb++;
    var m = Math.min(na, nb);
    return m >= 4 ? n / m : 0;
  }
  function repeatCount(auto, ts) {
    var since = ts - 14 * 864e5;
    return db.columns.filter(function (c) {
      return c.ts >= since && c.ts < ts && sim(c.auto, auto) >= 0.5;
    }).length;
  }

  /* ---------- 気分ごとの強さ（D-013） ---------- */
  function primaryMood(moods, lv) {
    var p = null;
    moods.forEach(function (m) {
      if (lv[m] != null && (p == null || lv[m] > lv[p])) p = m;
    });
    return p;
  }
  function syncLv(s) {
    if (!s.moods.length) return;
    s.moods.forEach(function (m) {
      if (s.lv[m] == null) s.lv[m] = 50;
    });
    var p = primaryMood(s.moods, s.lv);
    s.moodBefore = s.lv[p];
    if (s.lvAfter[p] != null) s.moodAfter = s.lvAfter[p];
  }
  function lvList(moods, lv, la) {
    return moods.filter(function (m) {
      return lv && lv[m] != null;
    }).map(function (m) {
      return esc(m) + ' ' + lv[m] + '%' + (la && la[m] != null ? ' → ' + la[m] + '%' : '');
    }).join('、');
  }
  function lvSliders(moods, vals) {
    return moods.map(function (m, i) {
      return '<div class="card" style="padding:14px 18px"><div style="display:flex;justify-content:space-between;align-items:baseline"><label for="lv' + i + '" class="small">' + esc(m) + '</label><span class="num" id="lvv' + i + '" style="font-size:26px;color:var(--mint)">' + vals[m] + '%</span></div><input id="lv' + i + '" data-lv="' + i + '" type="range" min="0" max="100" step="5" value="' + vals[m] + '"><div class="num tiny" style="display:flex;justify-content:space-between"><span>0</span><span>50</span><span>100</span></div></div>';
    }).join('');
  }

  /* 質問票（D-013 案F）の PHQ-9 日本語版は転載が禁じられているため外した（D-014） */
  /* ---------- 心の調子チェック WHO-5（D-015） ---------- */
  /* 設問文・選択肢・採点・解釈は、WHO が配布する日本語版（粟田主一 訳, 2002）のとおり。CC BY-NC-SA 3.0 IGO */
  var W5 = ['明るく，楽しい気分で過ごした。', '落ち着いた、リラックスした気分で過ごした。', '意欲的で，活動的に過ごした。', 'ぐっすりと休め，気持ちよくめざめた。', '日常生活の中に，興味のあることがたくさんあった。'];
  var W5_A = [[5, 'いつも'], [4, 'ほとんどいつも'], [3, '半分以上の期間を'], [2, '半分以下の期間を'], [1, 'ほんのたまに'], [0, 'まったくない']];
  var W5_SRC = '<p class="tiny" style="margin:0;line-height:1.7">WHO-5 精神的健康状態表（1998年版）の日本語版（粟田主一 訳, 2002年）を使っています。© Psychiatric Research Unit, WHO Collaborating Center for Mental Health, Frederiksborg General Hospital, DK-3400 Hillerød。原典: World Health Organization. The World Health Organization-Five Well-Being Index (WHO-5). Geneva: World Health Organization; 2024. License: CC-BY-NC-SA 3.0 IGO（<a href="https://creativecommons.org/licenses/by-nc-sa/3.0/igo/" target="_blank" rel="noopener" style="color:var(--mint)">ライセンスの条文</a>・<a href="https://www.who.int/publications/m/item/WHO-UCN-MSD-MHE-2024.01" target="_blank" rel="noopener" style="color:var(--mint)">WHO の配布ページ</a>）。日本語訳は WHO が作ったものではなく、WHO は訳の内容と正確さに責任を負いません。英語版が正本です。このアプリでの変更: 用紙の記入例と注意書きを省きました。用紙のチェック欄と数字（5〜0）の代わりに、選択肢をボタンで並べ、数字は表示していません。結果の説明では、用紙の解釈（13点未満、または0か1の回答があるときは、うつ病の調査票の実施をすすめる）を医療機関への相談のすすめに、変化の目安（百分率スコアで10％の差があれば有意な変化）を「100点に直した点数で10点以上の差が、意味のある変化の目安」に言い換えています。</p>';
  function w5Low(c) {
    return c.raw < 13 || c.a.some(function (v) {
      return v <= 1;
    });
  }
  function lastW5() {
    return db.who5.length ? db.who5[db.who5.length - 1] : null;
  }
  function checkDue() {
    var c = lastW5();
    return !c || Date.now() - c.ts >= 14 * 864e5;
  }
  var w5 = {
    a: [null, null, null, null, null],
    saved: null
  };
  function who5View() {
    var h = '<div class="stack"><div><p class="eyebrow">CHECK</p><h1>2週間ごとの心の調子チェック</h1><p class="lead">この2週間の心の調子を、5つの質問でふり返ります（WHO-5）。点数が高いほど、調子が良いことを示します。診断のためのものではありません。</p></div>';
    if (w5.saved) {
      var c = w5.saved,
        prev = db.who5.length > 1 ? db.who5[db.who5.length - 2] : null,
        low = w5Low(c);
      h += '<div class="card" style="border-radius:24px;padding:22px;display:flex;flex-direction:column;align-items:center;gap:6px"><span class="num" style="font-size:56px;line-height:1;color:var(--mint)">' + c.raw + '</span><span class="small">25点中（100点に直すと ' + c.raw * 4 + ' 点）</span></div>' + (low ? '<p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">心の調子が低めであることを示す結果です（合計が13点未満、または「ほんのたまに」「まったくない」と答えた質問があるとき）。この状態が続くときは、気分の落ち込みについて、医療機関で相談してみることを考えてください。</p>' : '<p style="margin:0;font-size:14px;line-height:1.8;color:var(--ink2)">低めのサイン（合計が13点未満、または「ほんのたまに」「まったくない」と答えた質問がある）は、出ていません。</p>') + (prev ? '<p class="small" style="margin:0;line-height:1.8">前回（' + fmt(prev.ts) + '）は ' + prev.raw + ' 点（100点に直すと ' + prev.raw * 4 + ' 点）でした。100点に直した点数で10点以上の差が、意味のある変化の目安とされています。</p>' : '<p class="small" style="margin:0;line-height:1.8">2週間後にもう一度答えると、変化が見えてきます。</p>') + (low ? sosBox(false) : '') + W5_SRC + '<div class="tiles" style="grid-template-columns:1fr 1fr"><a class="btn ghost" href="#/history">振り返りを見る</a><a class="btn mint" href="#/home">ホームへ</a></div>';
    } else {
      h += '<p style="margin:0;font-size:14px;line-height:1.7">以下の 5 つの各項目について、最近 2 週間のあなたの状態に最も近いものに印をつけてください．</p><p style="margin:0;font-size:14px;font-weight:700">最近2週間，私は・・</p>' + W5.map(function (q, i) {
        return '<div class="card" style="display:flex;flex-direction:column;gap:10px;padding:14px 16px"><p style="margin:0;font-size:14px;line-height:1.7"><span class="num" style="color:var(--mint);margin-right:6px">' + (i + 1) + '</span>' + esc(q) + '</p><div class="seg" style="grid-template-columns:repeat(2,minmax(0,1fr))" data-q="' + i + '">' + W5_A.map(function (a) {
          return '<button type="button" data-v="' + a[0] + '" aria-pressed="' + (w5.a[i] === a[0]) + '" style="height:44px">' + a[1] + '</button>';
        }).join('') + '</div></div>';
      }).join('') + '<button type="button" class="btn mint" id="w5Save">保存する</button>' + W5_SRC;
    }
    h += '</div>';
    $('#app').innerHTML = h;
    if (w5.saved) return;
    $$('.seg[data-q] button').forEach(function (b) {
      b.onclick = function () {
        var q = +b.parentNode.dataset.q;
        w5.a[q] = +b.dataset.v;
        $$('.seg[data-q="' + q + '"] button').forEach(function (x) {
          x.setAttribute('aria-pressed', x === b);
        });
      };
    });
    $('#w5Save').onclick = function () {
      var miss = w5.a.indexOf(null);
      if (miss >= 0) {
        alert(miss + 1 + '番目の質問に、まだ答えていません。');
        $('.seg[data-q="' + miss + '"]').scrollIntoView({
          block: 'center'
        });
        return;
      }
      var rec = {
        id: uid(),
        ts: Date.now(),
        a: w5.a.slice(),
        raw: w5.a.reduce(function (x, y) {
          return x + y;
        }, 0)
      };
      commit(d => {
        d.who5.push(rec);
      }, () => {
        w5 = {
          a: [null, null, null, null, null],
          saved: rec
        };
        render();
        window.scrollTo(0, 0);
      });
    };
  }
  function who5List() {
    if (!db.who5.length) return '';
    return '<section class="card" style="display:flex;flex-direction:column;gap:4px"><div style="display:flex;justify-content:space-between;align-items:baseline"><h2 style="font-size:13px">心の調子（WHO-5）</h2><a href="#/who5" class="small" style="color:var(--mint)">' + (checkDue() ? '答える' : 'もう一度答える') + '</a></div>' + db.who5.slice(-6).reverse().map(function (c) {
      return '<div class="row" style="gap:10px;padding:10px 0"><span class="tiny" style="min-width:44px;white-space:nowrap">' + fmt(c.ts) + '</span><span class="num" style="font-size:18px;color:var(--mint);width:28px">' + c.raw + '</span><span class="small" style="flex:1">25点中' + (w5Low(c) ? ' ・ 低めのサイン' : '') + '</span><button type="button" class="del" data-del="who5:' + c.id + '" style="margin:0">削除</button></div>';
    }).join('') + '<p class="tiny" style="margin:4px 0 0">点数が高いほど調子が良いことを示します。診断ではありません。</p></section>';
  }

  /* ---------- 使い方（心理教育） ---------- */
  function guide() {
    if (!db.guideSeen && !busy) {
      commit(d => {
        d.guideSeen = true;
      }, () => {});
    }
    var box = function (t, c) {
      return '<div style="border:1px solid ' + c + ';border-radius:14px;padding:10px 12px;text-align:center;font-size:13px;line-height:1.6">' + t + '</div>';
    };
    var arrow = '<div style="text-align:center;color:var(--sub);font-size:14px;line-height:1">↓</div>';
    var start = function (href, c, t, d) {
      return '<a class="row" href="' + href + '" style="align-items:flex-start"><span style="width:8px;height:8px;border-radius:4px;margin-top:8px;background:' + c + '"></span><span style="flex:1;display:flex;flex-direction:column;gap:2px"><b style="font-size:14px">' + t + '</b><span class="small">' + d + '</span></span></a>';
    };
    var h = '<div class="stack"><div><p class="eyebrow">GUIDE</p><h1>考え方と使い方</h1></div>' + '<section class="card stack" style="gap:12px"><h2>1. 気分は、出来事の「受け取り方」で変わる</h2>' + '<p class="small" style="margin:0;line-height:1.8">友人にメッセージを送って、半日たっても返事がないとします。</p>' + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">' + '<div class="stack" style="gap:6px">' + box('<span class="tiny">考え</span><br>嫌われたのかも', 'var(--amber)') + arrow + box('<span class="tiny">気分・体・行動</span><br>不安、胸が重い<br>何度もスマホを見る', 'var(--amber)') + '</div>' + '<div class="stack" style="gap:6px">' + box('<span class="tiny">考え</span><br>忙しいのかな', 'var(--mint)') + arrow + box('<span class="tiny">気分・体・行動</span><br>気にならない<br>用事を続ける', 'var(--mint)') + '</div></div>' + '<p class="small" style="margin:0;line-height:1.8">同じ出来事でも、そのとき頭に浮かんだ考えによって、気分も体の反応も行動も変わります。認知行動療法（CBT）は、このつながりに目を向けて、考えと行動の両方から、つらさを和らげていく方法です。</p>' + '<p class="small" style="margin:0;line-height:1.8">浮かんだ考えは、事実とは限りません。ただし、あなたの感じ方が「間違っている」という意味でもありません。つらい場面ではだれでも、考えが偏りやすくなります。コラムは、その考えを責めずに、ほかの見方がないかを確かめる練習です。</p></section>' + '<section class="card stack" style="gap:12px"><h2>2. 悪い流れは、どこからでもほどける</h2>' + '<p class="small" style="margin:0;line-height:1.8">考え・気分・体・行動は、互いに強め合います。たとえば、落ち込む → 出かけなくなる → 楽しいことや手ごたえのあることが減る → さらに落ち込む、という流れです。</p>' + '<p class="small" style="margin:0;line-height:1.8">逆に言えば、どこか1か所が変われば、流れはゆるみます。このアプリには、3つの入口があります。</p>' + '<ul class="small" style="margin:0;padding-left:1.2em;line-height:1.9"><li><b>考えから</b>: コラムを書く</li><li><b>行動から</b>: 小さく動く</li><li><b>体から</b>: 怒りのときの、ゆっくりした呼吸</li></ul></section>' + '<section class="card stack" style="gap:10px"><h2>3. どこから始める？</h2>' + start('#/act', 'var(--sky)', '落ち込みが強く、考えるのもおっくうなとき', '「小さく動く」から。気分が晴れるのを待たずに、小さな行動を先にするほうが取り組みやすいことが多いとされています。') + start('#/column', 'var(--mint)', '気持ちが大きく動いた場面を、少し落ち着いて振り返れるとき', '「コラムを書く」へ。その場面で浮かんだ考えを、7つの欄で整理します。') + start('#/anger', 'var(--amber)', 'いま、カッとしているとき', '「イライラしている」へ。書く前に、まず体を落ち着かせます。') + start('#/pain', 'var(--coral)', '腰の痛みが長引いていて、動くのが怖いとき', '「痛み」へ。痛みについての考えや、日常の動きに伴う痛みを記録します。') + '</section>' + '<section class="card stack" style="gap:10px"><h2>4. 続けるために</h2>' + '<ul class="small" style="margin:0;padding-left:1.2em;line-height:1.9"><li>ホームで、1日1回、気分をタップします。振り返りで、2週間の流れが見られます</li><li>記録は、週に数回でも十分です。うまく書けなくても、書き出すこと自体が練習になります</li><li>書いているうちに、かえってつらくなるときは、途中でやめて大丈夫です</li><li>2週間に1回、5つの質問で心の調子をふり返れます（ホームに案内が出ます）</li><li>同じ心配について、安心するために何度もコラムを書いているときは、書くより、行動で小さく試すほうが合うことがあります</li><li>つらさが2週間以上続くときや、生活に支障が出ているときは、医療機関への相談も考えてみてください</li></ul></section>' + sosBox(false) + '<a class="btn ghost" href="#/home">ホームへ</a></div>';
    $('#app').innerHTML = h;
  }

  /* ---------- ルーティング ---------- */
  var VIEWS = {
    home: home,
    column: column,
    act: actView,
    anger: anger,
    pain: painView,
    history: history,
    guide: guide,
    who5: who5View
  };
  function route() {
    var r = location.hash.replace(/^#\/?/, '') || 'home';
    return Object.hasOwn(VIEWS, r) ? r : 'home';
  }
  var last = null;
  function render() {
    if (!ready) return;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    var r = route();
    if (r === 'anger' && ang.phase === 'cool' && last !== 'anger') {
      ang.tick = 0;
    }
    if (r === 'who5' && last !== 'who5') w5 = {
      a: [null, null, null, null, null],
      saved: null
    };
    VIEWS[r]();
    $('#tabs').innerHTML = TABS.map(function (t) {
      return '<a href="#/' + t[0] + '"' + (t[0] === r ? ' aria-current="page"' : '') + '>' + svg(t[0]) + t[1] + '</a>';
    }).join('');
    if (r !== last && r !== 'history') window.scrollTo(0, 0);
    last = r;
  }
  window.addEventListener('hashchange', () => {
    last = null;
    window.scrollTo(0, 0);
    render();
  });
  if (wipeChannel) wipeChannel.onmessage = () => {
    if (Records.readRaw() === null) {
      suspended = null;
      forgetDraft();
      resetForms();
      if (ready && snapshot === null) render();else refresh();
    }
  };
  window.addEventListener('storage', e => {
    if (e.key !== Records.KEY && e.key !== null) return;
    if (e.newValue === null) {
      suspended = null;
      forgetDraft();
      resetForms();
    }
    refresh();
  });
  window.addEventListener('pageshow', e => {
    if (e.persisted) refresh();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && access) lockScreen();else if (!document.hidden) refresh();
  });
  window.addEventListener('pagehide', () => {
    if (access) lockScreen();
  });
  document.addEventListener('input', () => {
    if (route() === 'column') keepDraft();
  });
  document.addEventListener('click', e => {
    const a = e.target.closest('[data-review]');
    if (a) histTab = a.dataset.review;
    if (route() === 'column' && e.target.closest('button:not(#discard):not(#again)')) keepDraft();
  });
  refresh();
})();
