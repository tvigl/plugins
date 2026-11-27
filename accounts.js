/*!
 * «Мои аккаунты» для Lampa
 * Привязка своих аккаунтов Filmix, KinoPub, VoKino, GetsTV, SakhTV, Rezka и просмотр с ними.
 * Работает в любой Lampa, сервер Lampac не нужен.
 * Вопросы: Telegram @LampaClick
 */
(function () {
  'use strict';

  if (window.acc_plugin_loaded) return;
  window.acc_plugin_loaded = true;

  /* ===================== НАСТРОЙКИ ===================== */

  var VERSION = '1.4.1';

  // Свой Cloudflare Worker: через него идут KinoPub, VoKino, GetsTV, SakhTV, Rezka.
  // Можно указать несколько адресов — если первый не отвечает, плагин сам переключится на следующий.
  var PROXIES_OWN = [
    'https://filmix-cors.belberiinfo.workers.dev/'
    // , 'https://ЗАПАСНОЙ-воркер.workers.dev/'   // добавьте второй адрес для подстраховки
  ];
  // Filmix блокирует адреса Cloudflare, поэтому для него отдельный прокси (тоже можно несколько).
  var PROXIES_FX = [
    'https://cors.jacred.stream/'
    // , 'https://ЗАПАСНОЙ-прокси/'
  ];
  var PROXY_OWN = PROXIES_OWN[0];
  var PROXY_FX = PROXIES_FX[0];
  var PROXY_BAD = {};   // адрес прокси -> до какого времени считать его нерабочим

  var COMPONENT = 'acc_online';

  // Сборка: пункт «Vseti.click» = true
  var SCRIPT_SRC = (document.currentScript && document.currentScript.src) || '';
  var SHOW_VSETI = true;

  /* ===================== ОБЩЕЕ ===================== */

  function S(name, def) { return Lampa.Storage.get(name, def); }

  function esc(t) {
    return String(t == null ? '' : t).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function norm(s) {
    return String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');
  }

  function rnd(len, chars) {
    chars = chars || '0123456789abcdef';
    var s = '';
    for (var i = 0; i < len; i++) s += chars.charAt(Math.floor(Math.random() * chars.length));
    return s;
  }

  function movieYear(m) {
    return parseInt(((m.release_date || m.first_air_date || '0000') + '').slice(0, 4), 10) || 0;
  }

  function isSerial(m) {
    return !!(m.name || m.first_air_date || m.number_of_seasons);
  }

  function origTitle(m) {
    return m.original_title || m.original_name || '';
  }

  function ruTitle(m) {
    return m.title || m.name || '';
  }

  function sameTitle(a, b) {
    var x = norm(a), y = norm(b);
    return !!x && x === y;
  }

  function formatDate(ts) {
    var d = new Date(ts);
    if (isNaN(d.getTime())) return '';
    return ('0' + d.getDate()).slice(-2) + '.' + ('0' + (d.getMonth() + 1)).slice(-2) + '.' + d.getFullYear();
  }

  function daysLeft(ts) {
    if (!ts) return null;
    return Math.max(0, Math.ceil((ts - Date.now()) / 86400000));
  }

  function parseDate(str) {
    if (!str) return 0;
    if (typeof str === 'number') return str > 9999999999 ? str : str * 1000;
    var m = String(str).match(/(\d{2})\.(\d{2})\.(\d{4})/);
    var s = m ? m[3] + '-' + m[2] + '-' + m[1] : String(str).replace(' ', 'T');
    var ts = Date.parse(s);
    return isNaN(ts) ? 0 : ts;
  }

  function onPress(el, fn) {
    var last = 0;
    el.on('hover:enter click', function (e) {
      var now = Date.now();
      if (now - last < 400) return;
      last = now;
      fn(e);
    });
  }

  function copy(text, okText) {
    Lampa.Utils.copyTextToClipboard(text, function () {
      Lampa.Noty.show(okText || 'Скопировано');
    }, function () {
      Lampa.Noty.show('Не удалось скопировать');
    });
  }

  function isTV() {
    return Lampa.Platform && Lampa.Platform.tv && Lampa.Platform.tv();
  }

  function platformName() {
    if (isTV()) return 'ТВ';
    if (Lampa.Platform.is('android')) return 'Android';
    return 'ПК/браузер';
  }

  // Короткий код устройства для обезличенной статистики (tv / android / pc)
  function platCode() {
    if (isTV()) return 'tv';
    if (Lampa.Platform.is('android')) return 'android';
    return 'pc';
  }

  // Ссылка по выбранному качеству по умолчанию; плеер всё равно даёт переключать
  function preferredUrl(stream) {
    if (!stream) return null;
    var q = stream.quality || {};
    var keys = Object.keys(q);
    if (!keys.length) return stream.url;
    var order = keys.map(function (k) { return { k: k, n: parseInt(k, 10) || 0 }; }).sort(function (a, b) { return b.n - a.n; });
    var pref = S('acc_quality', 'max');
    if (pref === 'max') return q[order[0].k] || stream.url;
    var target = parseInt(pref, 10);
    var pick = order.filter(function (o) { return o.n && o.n <= target; })[0] || order[order.length - 1];
    return q[pick.k] || stream.url;
  }

  function linkOpener() {
    if (isTV()) return null;
    if (Lampa.Platform.is('android')) {
      if (typeof AndroidJS !== 'undefined' && typeof AndroidJS.openBrowser === 'function' && Lampa.Android && Lampa.Android.openBrowser) {
        return function (link) { Lampa.Android.openBrowser(link); };
      }
      return null;
    }
    if (Lampa.Platform.is('nw') && typeof nw !== 'undefined' && nw.Shell) {
      return function (link) { nw.Shell.openExternal(link); };
    }
    if (typeof window.open === 'function') return function (link) { window.open(link, '_blank'); };
    return null;
  }

  /* ===================== СЕТЬ ===================== */

  function slashed(u) {
    u = String(u).trim();
    return u && u.charAt(u.length - 1) !== '/' ? u + '/' : u;
  }

  function proxyList(kind) {
    return (kind === 'fx' ? PROXIES_FX : PROXIES_OWN).map(slashed).filter(Boolean);
  }

  function ownProxy() { return slashed(PROXIES_OWN[0]); }

  function proxyBad(u) { return PROXY_BAD[u] && PROXY_BAD[u] > Date.now(); }
  function markProxyBad(u) {
    PROXY_BAD[u] = Date.now() + 3 * 60 * 1000;
    proxyBeacon(u);
  }

  // Обезличенная отметка для статистики: только сервис, тип события и тип устройства.
  // Нужна, чтобы в статистике были видны все сервисы (Filmix идёт мимо воркера).
  var HIT_NAMES = { fx: 'filmix', kp: 'kinopub', vk: 'vokino', gt: 'getstv', sk: 'sakhtv', rz: 'rezka' };
  function hit(provId, ev) {
    try {
      var svc = HIT_NAMES[provId];
      var base = ownProxy();
      if (!svc || !base) return;
      var img = new Image();
      img.src = base + 'hit?s=' + svc + '&e=' + ev + '&p=' + platCode() + '&v=' + VERSION + '&t=' + Date.now();
    } catch (e) { }
  }

  // Лёгкий маячок: сообщаем воркеру через рабочий прокси, что какой-то прокси не ответил
  function proxyBeacon(u) {
    try {
      var good = proxyList('own').filter(function (x) { return x !== u && !proxyBad(x); })[0];
      if (!good) return;
      var img = new Image();
      img.src = good + 'pbeat?p=' + encodeURIComponent(u) + '&t=' + Date.now();
    } catch (e) { }
  }

  function errText(status) {
    if (!status) return 'нет связи с сервером';
    if (status === 401 || status === 403) return 'нет доступа (' + status + ')';
    if (status === 404) return 'не найдено';
    if (status === 429) return 'слишком много запросов, подождите';
    if (status >= 500) return 'сервис временно не работает (' + status + ')';
    return 'ошибка ' + status;
  }

  /**
   * Свой простой HTTP-клиент: нужны заголовки и POST, которых нет в Lampa.Reguest
   */
  function Http() {
    var list = [];

    // Отправка одного запроса на готовый адрес
    this.raw = function (o, url, ok, fail) {
      var xhr = new XMLHttpRequest();
      var headers = o.headers || {};
      var body = null;

      list.push(xhr);

      xhr.open(o.method || 'GET', url, true);
      xhr.timeout = o.timeout || 15000;

      for (var k in headers) {
        if (headers[k] != null) {
          try { xhr.setRequestHeader(k, headers[k]); } catch (e) { }
        }
      }

      if (o.body !== undefined && o.body !== null) {
        if (typeof o.body === 'string') body = o.body;
        else {
          body = JSON.stringify(o.body);
          try { xhr.setRequestHeader('Content-Type', 'application/json'); } catch (e) { }
        }
      }

      xhr.onreadystatechange = function () {
        if (xhr.readyState !== 4 || xhr._done) return;
        xhr._done = true;
        if (xhr._aborted) return;

        var json = null;
        try { json = xhr.responseText ? JSON.parse(xhr.responseText) : null; } catch (e) { }

        if (xhr.status >= 200 && xhr.status < 300) {
          if (json === null && o.json !== false) {
            if (fail) fail({ status: xhr.status, msg: 'сервис ответил непонятно' });
          } else ok(json !== null ? json : xhr.responseText, xhr);
        } else if (fail) {
          fail({ status: xhr.status, json: json, msg: errText(xhr.status), xhr: xhr });
        }
      };

      try { xhr.send(body); } catch (e) {
        if (fail) fail({ status: 0, msg: errText(0) });
      }
    };

    // Запрос через прокси с автоматическим переключением на запасной при сбое прокси
    this.req = function (o, ok, fail) {
      var _this = this;
      if (o.proxy === false || o.proxy === undefined) {
        return this.raw(o, o.url, ok, fail);
      }
      var list = proxyList(o.proxy);
      if (!list.length) return fail ? fail({ status: 0, msg: errText(0) }) : null;

      // тип устройства для обезличенной статистики — только через свой воркер
      // (сторонний прокси Filmix может не пропустить незнакомый заголовок)
      if (o.proxy === 'own') {
        o.headers = o.headers || {};
        if (o.headers['X-Plat'] == null) o.headers['X-Plat'] = platCode();
        if (o.headers['X-Ver'] == null) o.headers['X-Ver'] = VERSION;
      }

      (function attempt(i) {
        while (i < list.length - 1 && proxyBad(list[i])) i++;
        var url = list[i] + o.url;
        _this.raw(o, url, ok, function (e) {
          // сбой самого прокси (нет связи / 502 / 504) — пробуем следующий
          if ((e.status === 0 || e.status === 502 || e.status === 504) && i < list.length - 1) {
            markProxyBad(list[i]);
            attempt(i + 1);
          } else if (fail) fail(e);
        });
      })(0);
    };

    this.clear = function () {
      list.forEach(function (x) {
        x._aborted = true;
        try { x.abort(); } catch (e) { }
      });
      list = [];
    };
  }

  /* ===================== АККАУНТЫ ===================== */

  function getAcc(id) {
    var a = S('acc_' + id, {});
    return a && a.token ? a : null;
  }

  function saveAcc(id, a) {
    Lampa.Storage.set('acc_' + id, a || {});
  }

  function deviceId(id) {
    var key = 'acc_uid_' + id;
    var v = S(key, '');
    if (!v) {
      v = Lampa.Utils.uid ? Lampa.Utils.uid(16) : rnd(16);
      Lampa.Storage.set(key, v);
    }
    return v;
  }

  /* ===================== FILMIX ===================== */

  var FX_HOSTS = ['http://filmixapp.vip', 'http://filmixapp.cyou', 'http://fxapp.biz'];

  function fxArgs(token) {
    return 'app_lang=ru_RU&user_dev_apk=2.2.13&user_dev_id=' + deviceId('fx') +
      '&user_dev_name=Xiaomi+24069PC21G&user_dev_os=12&user_dev_token=' + encodeURIComponent(token || '') +
      '&user_dev_vendor=Xiaomi';
  }

  function fxApi(http, path, token, ok, fail, tries) {
    tries = tries || 0;
    var hi = parseInt(S('acc_fx_host', 0), 10) || 0;
    if (hi >= FX_HOSTS.length) hi = 0;

    http.req({
      url: FX_HOSTS[hi] + '/api/v2/' + path + (path.indexOf('?') > -1 ? '&' : '?') + fxArgs(token),
      proxy: 'fx'
    }, ok, function (e) {
      if (tries < FX_HOSTS.length - 1 && (e.status === 0 || e.status >= 500)) {
        Lampa.Storage.set('acc_fx_host', (hi + 1) % FX_HOSTS.length);
        fxApi(http, path, token, ok, fail, tries + 1);
      } else if (fail) fail(e);
    });
  }

  function fxAccount(token, u) {
    var until = u.pro_date ? parseDate(u.pro_date) : 0;
    var plan = u.is_pro_plus ? 'PRO+' : (u.is_pro ? 'PRO' : 'Бесплатный');
    return {
      token: token,
      name: u.display_name || u.login || 'Filmix',
      plan: plan,
      until: until,
      quality: u.is_pro_plus ? 2160 : (u.is_pro ? 1080 : 720),
      checked: Date.now()
    };
  }

  function fxMaxQuality(a) {
    return (a && a.quality) || 720;
  }

  function fxParse(post, a) {
    var pl = post && post.player_links;
    var res = { serial: false, seasons: [], movies: [] };
    if (!pl) return res;

    var max = fxMaxQuality(a);
    var qlist = function (list) {
      return (list || []).map(function (q) { return parseInt(q, 10); })
        .filter(function (q) { return q > 0 && q <= max; })
        .sort(function (x, y) { return y - x; });
    };
    var blocked = function (n) { return typeof n === 'string' && n.toLowerCase().indexOf('заблокировано') === 0; };
    var isMap = function (o) { return o && !Array.isArray(o) && typeof o === 'object' && Object.keys(o).length > 0; };

    if (isMap(pl.playlist)) {
      res.serial = true;

      Object.keys(pl.playlist).sort(function (x, y) { return parseInt(x, 10) - parseInt(y, 10); }).forEach(function (skey) {
        var snum = parseInt(skey === '-1' ? '1' : skey, 10) || 1;
        var season = { num: snum, label: 'Сезон ' + snum, voices: [] };
        var voices = pl.playlist[skey];

        Object.keys(voices).forEach(function (vname) {
          if (blocked(vname)) return;
          var eps = voices[vname];
          var keys = Array.isArray(eps) ? eps.map(function (x, i) { return String(i + 1); }) : Object.keys(eps);
          var list = [];

          keys.forEach(function (k, i) {
            var ep = Array.isArray(eps) ? eps[i] : eps[k];
            if (!ep || !ep.link) return;
            var q = qlist(ep.qualities);
            if (!q.length) return;

            var num = parseInt(k, 10), sn = snum;
            var m = ep.link.split('?')[0].split('/').pop().match(/s(\d+)e(\d+)/i);
            if (m) { sn = parseInt(m[1], 10); num = parseInt(m[2], 10); }
            if (isNaN(num)) return;

            list.push({ season: sn, episode: num, tpl: ep.link.replace(/\[[\d,\s]*\]/, '%s'), qualities: q });
          });

          list.sort(function (x, y) { return x.episode - y.episode; });
          if (list.length) season.voices.push({ name: vname, episodes: list });
        });

        if (season.voices.length) res.seasons.push(season);
      });
    } else if (pl.movie && pl.movie.length) {
      pl.movie.forEach(function (m) {
        if (!m || !m.link || blocked(m.translation)) return;
        var br = m.link.match(/\[([\d,\s]*)\]/);
        var q = qlist(br ? br[1].split(',') : []);
        if (!q.length) return;
        res.movies.push({ voice: m.translation || 'Оригинал', tpl: m.link.replace(/\[[\d,\s]*\]/, '%s'), qualities: q });
      });
    }

    return res;
  }

  function fxStream(tpl, qualities) {
    var map = {};
    qualities.forEach(function (q) { map[q + 'p'] = tpl.replace('%s', q).replace(/^http:\/\//i, 'https://'); });
    return { url: map[qualities[0] + 'p'], quality: map };
  }

  var FILMIX = {
    id: 'fx',
    name: 'Filmix',
    auth: 'code',
    site: 'https://filmix.my/consoles',
    siteLabel: 'filmix.my/consoles',
    about: 'Бесплатный аккаунт — до 720p, PRO — до 1080p, PRO+ — до 4K',

    codeStart: function (http, ok, fail) {
      fxApi(http, 'token_request', '', function (json) {
        if (json && json.code && json.user_code) ok({ user_code: json.user_code, temp: json.code, interval: 3 });
        else fail({ msg: 'Filmix не выдал код' });
      }, fail);
    },

    codePoll: function (http, temp, ok, fail) {
      fxApi(http, 'user_profile', temp, function (json) {
        ok(json && json.user_data ? fxAccount(temp, json.user_data) : null);
      }, function () { ok(null); });
    },

    profile: function (http, a, ok, fail) {
      fxApi(http, 'user_profile', a.token, function (json) {
        ok(json && json.user_data ? fxAccount(a.token, json.user_data) : null);
      }, fail);
    },

    unlink: function () { },

    search: function (http, a, movie, query, clarification, ok, fail) {
      var year = movieYear(movie), orig = origTitle(movie);

      fxApi(http, 'search?story=' + encodeURIComponent(query), a.token, function (json) {
        if (!Array.isArray(json)) return fail({ msg: 'сервис ответил непонятно' });

        var list = json.map(function (c) {
          var y = parseInt(c.year || ((c.alt_name || '').split('-').pop()), 10) || 0;
          return {
            id: c.id,
            year: y,
            title: c.title + (c.original_title && c.original_title !== c.title ? ' / ' + c.original_title : ''),
            orig: c.original_title,
            info: [y || '', (c.categories || []).slice(0, 3).join(', ')].filter(Boolean).join(' ● ')
          };
        });

        if (!clarification) {
          var near = list.filter(function (c) { return !year || Math.abs(c.year - year) <= 1; });
          var hit = near.filter(function (c) { return c.year === year && sameTitle(c.orig, orig); })[0] ||
            near.filter(function (c) { return sameTitle(c.orig, orig); })[0];
          if (!hit && near.length === 1) hit = near[0];
          if (hit) return ok({ id: hit.id });
        }

        ok({ list: list });
      }, fail);
    },

    view: function (http, a, ctx, state, ok, fail) {
      function build() {
        var d = ctx.cache.fx;
        if (!d.seasons.length && !d.movies.length) return fail({ msg: 'Filmix не отдаёт видео для этого фильма (возможно, оно заблокировано)', empty: true });

        if (d.serial) {
          var si = Math.min(state.season || 0, d.seasons.length - 1);
          var season = d.seasons[si];
          var names = season.voices.map(function (v) { return v.name; });
          var vi = Math.max(0, names.indexOf(state.voice));
          var voice = season.voices[vi];

          ok({
            filters: { voice: names, season: d.seasons.map(function (s) { return s.label; }) },
            chosen: { voice: voice.name, season: si },
            items: voice.episodes.map(function (ep) {
              return {
                season: ep.season, episode: ep.episode, title: 'Серия ' + ep.episode, voice: voice.name,
                quality: ep.qualities[0] + 'p', stream: fxStream(ep.tpl, ep.qualities)
              };
            })
          });
        } else {
          ok({
            filters: {},
            chosen: {},
            items: d.movies.map(function (m) {
              return { title: m.voice, voice: m.voice, quality: m.qualities[0] + 'p', stream: fxStream(m.tpl, m.qualities) };
            })
          });
        }
      }

      if (ctx.cache.fx) return build();

      fxApi(http, 'post/' + ctx.id, a.token, function (json) {
        if (!json || !json.player_links) return fail({ msg: 'сервис ответил непонятно' });
        ctx.cache.fx = fxParse(json, a);
        build();
      }, fail);
    }
  };

  /* ===================== KINOPUB ===================== */

  var KP_HOST = 'https://api.srvkp.com';
  var KP_CLIENT = 'client_id=xbmc&client_secret=cgg3gtifu46urtfp2zp1nqtba0k2ezxh';

  function kpTokenAcc(json, old) {
    var a = old ? JSON.parse(JSON.stringify(old)) : {};
    a.token = json.access_token;
    if (json.refresh_token) a.refresh = json.refresh_token;
    a.expires = Date.now() + (parseInt(json.expires_in, 10) || 3600) * 1000;
    return a;
  }

  function kpRefresh(http, a, cb) {
    if (!a.refresh) return cb(null);
    http.req({
      url: KP_HOST + '/oauth2/token?grant_type=refresh_token&' + KP_CLIENT + '&refresh_token=' + encodeURIComponent(a.refresh),
      method: 'POST', body: '', proxy: 'own'
    }, function (json) {
      if (json && json.access_token) {
        var n = kpTokenAcc(json, a);
        saveAcc('kp', n);
        cb(n);
      } else cb(null);
    }, function () { cb(null); });
  }

  /**
   * Запрос к KinoPub с автоматическим продлением токена
   */
  function kpApi(http, a, path, ok, fail, opts) {
    opts = opts || {};

    function go(acc, retried) {
      http.req({
        url: KP_HOST + path + (path.indexOf('?') > -1 ? '&' : '?') + 'access_token=' + encodeURIComponent(acc.token),
        method: opts.method || 'GET',
        body: opts.body,
        proxy: 'own'
      }, ok, function (e) {
        if ((e.status === 401 || e.status === 403) && !retried) {
          kpRefresh(http, acc, function (n) {
            if (n) go(n, true);
            else fail({ status: 401, msg: 'нет доступа', auth: true });
          });
        } else fail(e);
      });
    }

    if (a.expires && Date.now() > a.expires - 60000) {
      kpRefresh(http, a, function (n) { go(n || a, !!n); });
    } else go(a, false);
  }

  function kpAudioName(a) {
    var name = (a.author && a.author.title) || (a.type && a.type.title) || (a.lang === 'eng' ? 'Оригинал' : 'По умолчанию');
    if (a.lang && a.lang !== 'rus' && name.indexOf(a.lang) === -1) name += ' (' + a.lang + ')';
    return name;
  }

  function kpStream(files, audioIndex, subs) {
    var map = {};
    var order = [];
    (files || []).forEach(function (f) {
      var url = f.url && f.url.hls ? f.url.hls.replace('a1.m3u8', 'a' + (audioIndex || 1) + '.m3u8') : (f.url && f.url.http);
      if (!url) return;
      var q = String(f.quality || '').replace(/p$/i, '');
      var label = (q ? q + 'p' : 'auto');
      if (!map[label]) { map[label] = url; order.push(parseInt(q, 10) || 0); }
    });
    order.sort(function (x, y) { return y - x; });
    var best = order.length ? (order[0] ? order[0] + 'p' : 'auto') : null;
    if (!best) return null;
    return {
      url: map[best],
      quality: map,
      subtitles: (subs || []).filter(function (s) { return s.url; }).map(function (s) { return { label: s.lang || 'sub', url: s.url }; })
    };
  }

  function bestQ(st) {
    if (!st || !st.quality) return '';
    return Object.keys(st.quality).sort(function (x, y) { return (parseInt(y, 10) || 0) - (parseInt(x, 10) || 0); })[0] || '';
  }

  var KINOPUB = {
    id: 'kp',
    name: 'KinoPub',
    auth: 'code',
    site: 'https://kino.pub/device',
    siteLabel: 'kino.pub/device',
    about: 'Нужна активная подписка KinoPub',

    codeStart: function (http, ok, fail) {
      http.req({ url: KP_HOST + '/oauth2/device?grant_type=device_code&' + KP_CLIENT, method: 'POST', body: '', proxy: 'own' }, function (json) {
        if (json && json.code && json.user_code) ok({ user_code: json.user_code, temp: json.code, interval: Math.max(3, parseInt(json.interval, 10) || 5) });
        else fail({ msg: 'KinoPub не выдал код' });
      }, fail);
    },

    codePoll: function (http, temp, ok) {
      http.req({ url: KP_HOST + '/oauth2/device?grant_type=device_token&' + KP_CLIENT + '&code=' + encodeURIComponent(temp), method: 'POST', body: '', proxy: 'own' }, function (json) {
        if (!json || !json.access_token) return ok(null);
        var a = kpTokenAcc(json);
        a.name = 'KinoPub';
        // сообщим KinoPub имя устройства (видно в списке устройств на сайте)
        http.req({
          url: KP_HOST + '/v1/device/notify?access_token=' + encodeURIComponent(a.token),
          method: 'POST', body: 'title=' + encodeURIComponent('Lampa') + '&hardware=Lampa&software=Lampa',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, proxy: 'own'
        }, function () { }, function () { });
        KINOPUB.profile(http, a, function (full) { ok(full || a); }, function () { ok(a); });
      }, function () { ok(null); });
    },

    profile: function (http, a, ok, fail) {
      kpApi(http, a, '/v1/user', function (json) {
        var u = (json && json.user) || {};
        var sub = u.subscription || {};
        var n = JSON.parse(JSON.stringify(getAcc('kp') || a));
        n.name = u.username || n.name || 'KinoPub';
        n.plan = sub.active ? 'Подписка активна' : 'Нет подписки';
        n.until = sub.end_time ? parseDate(sub.end_time) : 0;
        n.checked = Date.now();
        ok(n);
      }, function (e) {
        if (e.auth) ok(null);
        else fail(e);
      });
    },

    unlink: function (http, a) {
      kpApi(http, a, '/v1/device/unlink', function () { }, function () { }, { method: 'POST', body: '' });
    },

    search: function (http, a, movie, query, clarification, ok, fail) {
      var year = movieYear(movie);
      var imdb = movie.imdb_id ? String(movie.imdb_id).replace('tt', '') : '';
      var kpid = parseInt(movie.kinopoisk_id || movie.kp_id, 10) || 0;

      kpApi(http, a, '/v1/items/search?q=' + encodeURIComponent(query) + '&field=title&perpage=100', function (json) {
        var items = (json && json.items) || [];
        var list = items.filter(function (i) { return i.type !== '3d'; }).map(function (i) {
          return { id: i.id, year: i.year, title: i.title, info: [i.year, i.voice].filter(Boolean).join(' ● '), raw: i };
        });

        if (!clarification) {
          var hit = list.filter(function (c) {
            return (imdb && c.raw.imdb && String(c.raw.imdb) === imdb) || (kpid && c.raw.kinopoisk === kpid);
          })[0];

          if (!hit) {
            var parts = function (t) { return String(t || '').split('/').map(norm); };
            var want = [norm(ruTitle(movie)), norm(origTitle(movie))];
            var near = list.filter(function (c) {
              return (!year || Math.abs(c.year - year) <= 1) && parts(c.title).some(function (p) { return p && want.indexOf(p) > -1; });
            });
            if (near.length === 1) hit = near[0];
          }

          if (hit) return ok({ id: hit.id });
        }

        ok({ list: list });
      }, fail);
    },

    view: function (http, a, ctx, state, ok, fail) {
      function build() {
        var item = ctx.cache.kp;

        if (item.videos && item.videos.length) {
          var v0 = item.videos[0];
          var audios = v0.audios && v0.audios.length ? v0.audios : [{ index: 1 }];
          var names = audios.map(kpAudioName);
          var vi = Math.max(0, names.indexOf(state.voice));
          var aIndex = audios[vi].index || 1;

          ok({
            filters: names.length > 1 ? { voice: names } : {},
            chosen: { voice: names[vi] },
            items: item.videos.map(function (v, i) {
              var st = kpStream(v.files, aIndex, v.subtitles);
              return {
                title: item.videos.length > 1 ? (v.title || 'Часть ' + (i + 1)) : names[vi],
                voice: names[vi],
                quality: bestQ(st),
                stream: st
              };
            }).filter(function (i) { return i.stream; })
          });
        } else if (item.seasons && item.seasons.length) {
          var seasons = item.seasons.slice().sort(function (x, y) { return x.number - y.number; });
          var si = Math.min(state.season || 0, seasons.length - 1);
          var season = seasons[si];
          var first = (season.episodes && season.episodes[0]) || {};
          var vnames = [];
          (first.audios || []).forEach(function (au) {
            var n = kpAudioName(au);
            if (vnames.indexOf(n) === -1) vnames.push(n);
          });
          if (!vnames.length) vnames.push('По умолчанию');
          var vi2 = Math.max(0, vnames.indexOf(state.voice));
          var want = vnames[vi2];

          ok({
            filters: { voice: vnames, season: seasons.map(function (s) { return 'Сезон ' + s.number; }) },
            chosen: { voice: want, season: si },
            items: (season.episodes || []).map(function (ep) {
              var idx = 1;
              (ep.audios || []).forEach(function (au) { if (kpAudioName(au) === want) idx = au.index; });
              var st = kpStream(ep.files, idx, ep.subtitles);
              return {
                season: season.number, episode: ep.number,
                title: ep.title ? ep.number + '. ' + ep.title : 'Серия ' + ep.number,
                voice: want,
                quality: bestQ(st),
                stream: st
              };
            }).filter(function (i) { return i.stream; })
          });
        } else fail({ msg: 'На KinoPub нет видео для этого фильма', empty: true });
      }

      if (ctx.cache.kp) return build();

      kpApi(http, a, '/v1/items/' + ctx.id, function (json) {
        if (!json || !json.item) return fail({ msg: 'сервис ответил непонятно' });
        ctx.cache.kp = json.item;
        build();
      }, fail);
    }
  };

  /* ===================== VOKINO ===================== */

  var VK_HOST = 'http://api.vokino.org';

  function vkUrl(path, a) {
    return VK_HOST + path + (path.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(a.token);
  }

  function vkNum(str) {
    var m = String(str || '').match(/(\d+)/);
    return m ? parseInt(m[1], 10) : 0;
  }

  var VOKINO = {
    id: 'vk',
    name: 'VoKino',
    auth: 'login',
    site: 'https://vokino.pro',
    siteLabel: 'vokino.pro',
    loginLabel: 'Почта',
    about: 'Нужна подписка VoKino. Внутри VoKino есть несколько источников — переключаются в фильтре',

    login: function (http, login, pass, ok, fail) {
      http.req({
        url: VK_HOST + '/v2/auth?email=' + encodeURIComponent(login) + '&passwd=' + encodeURIComponent(pass) + '&deviceid=' + rnd(8, '0123456789'),
        proxy: 'own'
      }, function (json) {
        if (json && json.authToken) ok({ token: json.authToken, name: login, plan: '', checked: Date.now() });
        else fail({ msg: (json && json.error) || 'Неверная почта или пароль' });
      }, fail);
    },

    profile: function (http, a, ok) { ok(a); },
    unlink: function () { },

    search: function (http, a, movie, query, clarification, ok, fail) {
      var kpid = parseInt(movie.kinopoisk_id || movie.kp_id, 10) || 0;
      if (kpid && !clarification) return ok({ id: String(kpid) });

      var year = movieYear(movie);
      http.req({ url: vkUrl('/v2/search?name=' + encodeURIComponent(query) + '&page=1', a), proxy: 'own' }, function (json) {
        var list = ((json && json.channels) || []).map(function (c) {
          var d = c.details || {};
          var y = parseInt(String(d.released || '').slice(0, 4), 10) || 0;
          return {
            id: d.ident || d.id, year: y, orig: d.originalname, ru: d.name,
            title: (d.name || '') + (d.originalname && d.originalname !== d.name ? ' / ' + d.originalname : ''),
            info: [y || '', d.type || ''].filter(Boolean).join(' ● ')
          };
        }).filter(function (c) { return c.id; });

        if (!clarification) {
          var near = list.filter(function (c) {
            return (!year || Math.abs(c.year - year) <= 1) && (sameTitle(c.orig, origTitle(movie)) || sameTitle(c.ru, ruTitle(movie)));
          });
          if (near.length === 1) return ok({ id: near[0].id });
        }

        ok({ list: list });
      }, fail);
    },

    view: function (http, a, ctx, state, ok, fail) {
      var cache = ctx.cache;

      function sources(cb) {
        if (cache.vkSources) return cb(cache.vkSources);
        http.req({ url: vkUrl('/v2/view/' + encodeURIComponent(ctx.id), a), proxy: 'own' }, function (json) {
          var list = [];
          var online = json && json.online;
          if (online && typeof online === 'object') {
            Object.keys(online).forEach(function (k) {
              if (online[k] && online[k].playlist_url) {
                var item = { title: k, balancer: k.toLowerCase() };
                if (k === 'Vokino') list.unshift(item); else list.push(item);
              }
            });
          }
          cache.vkSources = list;
          cb(list);
        }, fail);
      }

      function online(balancer, query, cb) {
        var key = 'vk:' + balancer + ':' + (query || '');
        if (cache[key]) return cb(cache[key]);
        var path = '/v2/online/' + balancer + '/' + encodeURIComponent(ctx.id) + (query ? '?' + query : '');
        http.req({ url: vkUrl(path, a), proxy: 'own' }, function (json) {
          if (!json || !json.channels || !json.channels.length) return fail({ msg: 'В этом источнике нет видео', empty: true });
          cache[key] = json;
          cb(json);
        }, fail);
      }

      function voiceMenu(json) {
        var menu = (json.menu || []).filter(function (m) { return /^(Перевод|Переводы|Озвучка|Озвучки)$/.test(m.title); })[0];
        return (menu && menu.submenu) || [];
      }

      sources(function (list) {
        if (!list.length) return fail({ msg: 'На VoKino нет видео для этого фильма', empty: true });

        var snames = list.map(function (s) { return s.title; });
        var srcI = Math.max(0, snames.indexOf(state.source));
        var src = list[srcI];

        online(src.balancer, '', function (base) {
          var voices = voiceMenu(base);
          var vnames = voices.map(function (v) { return v.title; });
          var vi = vnames.indexOf(state.voice);
          if (vi < 0) {
            vi = 0;
            voices.forEach(function (v, i) { if (v.selected) vi = i; });
          }
          var voice = voices[vi];

          var finish = function (data) {
            var filters = { source: snames };
            var chosen = { source: src.title };
            if (vnames.length) { filters.voice = vnames; chosen.voice = vnames[vi]; }

            var ch = data.channels;
            var isSub = ch[0] && (ch[0].playlist_url === 'submenu' || ch[0].playlist_url === 'sumbenu');
            var mk = function (e, s, n, title) {
              var it = { season: s, episode: n, title: title, voice: chosen.voice || src.title, quality: (e.quality_full || '').replace('2160p.', '4K ') };
              if (e.stream_url) it.stream = { url: e.stream_url };
              else if (e.data_url) {
                it.resolve = function (cb) {
                  http.req({ url: e.data_url.indexOf('token=') > -1 ? e.data_url : e.data_url + (e.data_url.indexOf('?') > -1 ? '&' : '?') + 'token=' + encodeURIComponent(a.token), proxy: 'own' }, function (j) {
                    var st = ((j && j.streams) || []).filter(function (x) { return x.stream_url; })[0];
                    cb(st ? { url: st.stream_url } : null);
                  }, function () { cb(null); });
                };
              } else return null;
              return it;
            };

            if (isSub) {
              filters.season = ch.map(function (c, i) { return c.title || ('Сезон ' + (i + 1)); });
              var si = Math.min(state.season || 0, ch.length - 1);
              chosen.season = si;
              var snum = vkNum(ch[si].title) || (si + 1);
              ok({
                filters: filters, chosen: chosen,
                items: (ch[si].submenu || []).map(function (e, i) {
                  var em = String(e.ident || '').match(/e(\d+)/i);
                  var n = (em ? parseInt(em[1], 10) : 0) || vkNum(e.title) || vkNum(e.ident) || (i + 1);
                  return mk(e, snum, n, e.title || ('Серия ' + n));
                }).filter(Boolean)
              });
            } else {
              ok({
                filters: filters, chosen: chosen,
                items: ch.map(function (e) {
                  var name = (e.title || e.quality_full || 'Видео').replace('2160p.', '4K ');
                  if (e.extra && e.extra.size) name += ' — ' + e.extra.size;
                  return mk(e, 0, 0, name);
                }).filter(Boolean)
              });
            }
          };

          if (voice && !voice.selected && voice.playlist_url && voice.playlist_url.indexOf('?') > -1) {
            online(src.balancer, voice.playlist_url.split('?')[1], finish);
          } else finish(base);
        });
      });
    }
  };

  /* ===================== GETSTV ===================== */

  var GT_HOST = 'https://getstv.com';

  function gtApi(http, a, path, ok, fail) {
    http.req({ url: GT_HOST + path, headers: { Authorization: 'Bearer ' + a.token }, proxy: 'own' }, ok, function (e) {
      if (e.status === 401) e.auth = true;
      fail(e);
    });
  }

  function gtName(t) {
    t = t || {};
    return t.ru && t.en && t.ru !== t.en ? t.ru + ' / ' + t.en : (t.ru || t.en || '');
  }

  var GETSTV = {
    id: 'gt',
    name: 'GetsTV',
    auth: 'login',
    site: 'https://getstv.com/user',
    siteLabel: 'getstv.com',
    loginLabel: 'Почта',
    about: 'Нужна подписка GetsTV',

    login: function (http, login, pass, ok, fail) {
      http.req({
        url: GT_HOST + '/api/login', method: 'POST', proxy: 'own',
        body: { email: login, password: pass, fingerprint: rnd(32), device: {} }
      }, function (json) {
        if (json && json.token) ok({ token: json.token, name: login, plan: '', checked: Date.now() });
        else fail({ msg: (json && (json.message || json.error)) || 'Неверная почта или пароль' });
      }, function (e) {
        fail({ msg: e.status === 400 || e.status === 401 ? 'Неверная почта или пароль' : e.msg });
      });
    },

    profile: function (http, a, ok) { ok(a); },
    unlink: function () { },

    search: function (http, a, movie, query, clarification, ok, fail) {
      var year = movieYear(movie);
      gtApi(http, a, '/api/movies?skip=0&sort=updated&searchText=' + encodeURIComponent(query), function (json) {
        var list = (Array.isArray(json) ? json : []).map(function (j) {
          var y = parseInt(String(j.released || '').slice(0, 4), 10) || 0;
          return { id: j._id, year: y, t: j.title || {}, title: gtName(j.title), info: [y || '', j.contentType || ''].filter(Boolean).join(' ● ') };
        });

        if (!clarification) {
          var near = list.filter(function (c) {
            return (!year || c.year === year) &&
              (sameTitle(c.t.ru, ruTitle(movie)) || sameTitle(c.t.en, origTitle(movie)) || sameTitle(c.t.ru, origTitle(movie)) || sameTitle(c.t.en, ruTitle(movie)));
          });
          if (near.length === 1) return ok({ id: near[0].id });
        }

        ok({ list: list });
      }, fail);
    },

    resolve: function (http, a, mediaId, cb) {
      gtApi(http, a, '/api/media/' + mediaId + '?format=m3u8&protocol=https', function (j) {
        var res = ((j && j.resolutions) || []).slice().sort(function (x, y) { return y.type - x.type; });
        if (!res.length) return cb(null);
        var map = {};
        res.forEach(function (r) { map[r.type + 'p'] = r.url; });
        cb({
          url: res[0].url, quality: map,
          subtitles: ((j && j.subtitles) || []).map(function (s) { return { label: s.lang, url: s.url }; })
        });
      }, function () { cb(null); });
    },

    view: function (http, a, ctx, state, ok, fail) {
      function build() {
        var d = ctx.cache.gt;

        if (d.type === 'movie') {
          var media = d.media || [];
          if (!media.length) return fail({ msg: 'На GetsTV нет видео для этого фильма', empty: true });
          ok({
            filters: {}, chosen: {},
            items: media.map(function (m) {
              return {
                title: m.trName || 'Видео', voice: m.trName || '', quality: m.sourceType || '',
                resolve: function (cb) { GETSTV.resolve(http, a, m._id, cb); }
              };
            })
          });
        } else {
          var seasons = (d.seasons || []).slice().sort(function (x, y) { return x.seasonNum - y.seasonNum; });
          if (!seasons.length) return fail({ msg: 'На GetsTV нет серий', empty: true });
          var si = Math.min(state.season || 0, seasons.length - 1);
          var season = seasons[si];
          var voices = [], vids = [];
          (season.episodes || []).forEach(function (e) {
            (e.trs || []).forEach(function (t) {
              if (vids.indexOf(t.trId) === -1) { vids.push(t.trId); voices.push(t.trName); }
            });
          });
          var vi = Math.max(0, voices.indexOf(state.voice));
          var trId = vids[vi];

          ok({
            filters: { voice: voices, season: seasons.map(function (s) { return 'Сезон ' + s.seasonNum; }) },
            chosen: { voice: voices[vi], season: si },
            items: (season.episodes || []).map(function (e) {
              var tr = (e.trs || []).filter(function (t) { return t.trId === trId; })[0];
              if (!tr) return null;
              return {
                season: season.seasonNum, episode: e.episodeNum, title: 'Серия ' + e.episodeNum, voice: tr.trName,
                resolve: function (cb) { GETSTV.resolve(http, a, tr._id, cb); }
              };
            }).filter(Boolean).sort(function (x, y) { return x.episode - y.episode; })
          });
        }
      }

      if (ctx.cache.gt) return build();
      gtApi(http, a, '/api/movies/' + ctx.id, function (json) {
        if (!json) return fail({ msg: 'сервис ответил непонятно' });
        ctx.cache.gt = json;
        build();
      }, fail);
    }
  };

  /* ===================== SAKHTV ===================== */

  var SK_HOST = 'https://api.sakh.tv';

  function skHeaders(token) {
    return { 'x-force-code': '1', 'x-app-id': '5', 'authorization': token };
  }

  function skApi(http, a, path, ok, fail) {
    http.req({ url: SK_HOST + path, headers: skHeaders(a.token), proxy: 'own' }, ok, function (e) {
      if (e.status === 401) e.auth = true;
      fail(e);
    });
  }

  var SAKHTV = {
    id: 'sk',
    name: 'SakhTV',
    auth: 'login',
    site: 'https://sakh.tv',
    siteLabel: 'sakh.tv',
    loginLabel: 'Логин',
    about: 'Нужна подписка SakhTV',

    login: function (http, login, pass, ok, fail) {
      var uuid = rnd(8) + '-' + rnd(4) + '-4' + rnd(3) + '-a' + rnd(3) + '-' + rnd(12);
      http.req({
        url: SK_HOST + '/v2/users/login', method: 'POST', proxy: 'own',
        headers: skHeaders(uuid), body: { login: login, password: pass }
      }, function (json) {
        if (json && json.token) ok({ token: json.token, name: login, plan: '', checked: Date.now() });
        else fail({ msg: (json && (json.message || json.error)) || 'Неверный логин или пароль' });
      }, function (e) {
        fail({ msg: e.status === 400 || e.status === 401 || e.status === 422 ? 'Неверный логин или пароль' : e.msg });
      });
    },

    profile: function (http, a, ok) { ok(a); },
    unlink: function () { },

    search: function (http, a, movie, query, clarification, ok, fail) {
      var serial = isSerial(movie), year = movieYear(movie);
      var imdb = movie.imdb_id || '';
      var kpid = parseInt(movie.kinopoisk_id || movie.kp_id, 10) || 0;
      var q = clarification ? query : (origTitle(movie) || query);

      skApi(http, a, '/v2/common/search?query=' + encodeURIComponent(q) + '&amount=20', function (json) {
        var items = (json && (serial ? json.serials : json.movies)) || [];
        var list = items.map(function (i) {
          var ru = i.name || i.ru_title, en = i.ename || i.origin_title;
          var y = i.release_date ? parseInt(String(i.release_date).split('-')[0], 10) : (i.year || 0);
          return {
            id: serial ? i.tvshow : (i.id_alpha || i.tvshow), year: y, ru: ru, en: en, raw: i,
            title: ru && en && ru !== en ? ru + ' / ' + en : (ru || en || ''), info: y ? String(y) : ''
          };
        }).filter(function (c) { return c.id; });

        if (!clarification) {
          var hit = list.filter(function (c) {
            return (imdb && c.raw.imdb_url && String(c.raw.imdb_url).indexOf(imdb) > -1) || (kpid && c.raw.kp_id === kpid);
          })[0];
          if (!hit) {
            var near = list.filter(function (c) {
              return c.year === year && (sameTitle(c.ru, ruTitle(movie)) || sameTitle(c.en, origTitle(movie)));
            });
            if (near.length === 1) hit = near[0];
          }
          if (hit) return ok({ id: hit.id });
        }

        ok({ list: list });
      }, fail);
    },

    view: function (http, a, ctx, state, ok, fail) {
      var cache = ctx.cache;

      if (!ctx.serial) {
        if (cache.skMovie) return ok(cache.skMovie);
        return skApi(http, a, '/v2/movie/' + ctx.id, function (json) {
          var url = json && json.sources && json.sources['default'];
          if (!url) return fail({ msg: 'На SakhTV нет видео для этого фильма', empty: true });
          cache.skMovie = { filters: {}, chosen: {}, items: [{ title: 'SakhTV', voice: 'SakhTV', quality: 'auto', stream: { url: url } }] };
          ok(cache.skMovie);
        }, fail);
      }

      function seasons(cb) {
        if (cache.skSeasons) return cb(cache.skSeasons);
        skApi(http, a, '/v1/serials/get?tvshow=' + encodeURIComponent(ctx.id), function (json) {
          var list = ((json && json.seasons) || []).filter(function (s) { return parseInt(s.index, 10) > 0; })
            .sort(function (x, y) { return parseInt(x.index, 10) - parseInt(y.index, 10); });
          if (!list.length) return fail({ msg: 'На SakhTV нет серий', empty: true });
          cache.skSeasons = list;
          cb(list);
        }, fail);
      }

      function episodes(seasonId, cb) {
        var key = 'skEp' + seasonId;
        if (cache[key]) return cb(cache[key]);
        skApi(http, a, '/v1/serials/get_episodes?season_id=' + seasonId, function (json) {
          cache[key] = Array.isArray(json) ? json : [];
          cb(cache[key]);
        }, fail);
      }

      function playlist(seasonId, rg, cb) {
        var key = 'skPl' + seasonId + ':' + rg;
        if (cache[key]) return cb(cache[key]);
        skApi(http, a, '/v1/serial/watch/get_playlist?season_id=' + seasonId + '&rg=' + encodeURIComponent(rg), function (json) {
          cache[key] = Array.isArray(json) ? json : [];
          cb(cache[key]);
        }, fail);
      }

      seasons(function (list) {
        var si = Math.min(state.season || 0, list.length - 1);
        var season = list[si];

        episodes(season.id, function (eps) {
          var voices = [], rgs = [];
          eps.forEach(function (e) {
            (e.rgs || []).forEach(function (r) {
              if (rgs.indexOf(r.rg) === -1) { rgs.push(r.rg); voices.push(r.runame || r.rg); }
            });
          });
          if (!rgs.length) return fail({ msg: 'В этом сезоне нет видео', empty: true });
          var vi = Math.max(0, voices.indexOf(state.voice));

          playlist(season.id, rgs[vi], function (pl) {
            var snum = parseInt(season.index, 10);
            ok({
              filters: { voice: voices, season: list.map(function (s) { return 'Сезон ' + s.index; }) },
              chosen: { voice: voices[vi], season: si },
              items: eps.map(function (e) {
                var has = (e.rgs || []).some(function (r) { return r.rg === rgs[vi]; });
                var p = pl.filter(function (x) { return String(x.episode_index) === String(e.index); })[0];
                if (!has || !p || !p.episode_playlist) return null;
                var n = parseInt(e.index, 10);
                return {
                  season: snum, episode: n, title: e.name ? n + '. ' + e.name : 'Серия ' + n,
                  voice: voices[vi], quality: 'auto', stream: { url: p.episode_playlist }
                };
              }).filter(Boolean)
            });
          });
        });
      });
    }
  };

  /* ===================== REZKA ===================== */

  var RZ_HOST = 'https://rezka.ag';

  /* --- SHA-256 (для проверки «не робот» Anubis) --- */
  var SHA_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];

  function utf8(str) {
    var out = [];
    for (var i = 0; i < str.length; i++) {
      var c = str.charCodeAt(i);
      if (c < 128) out.push(c);
      else if (c < 2048) out.push(192 | (c >> 6), 128 | (c & 63));
      else out.push(224 | (c >> 12), 128 | ((c >> 6) & 63), 128 | (c & 63));
    }
    return out;
  }

  function sha256hex(bytes) {
    var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
    var l = bytes.length, msg = bytes.slice(0);
    msg.push(0x80);
    while (msg.length % 64 !== 56) msg.push(0);
    var bits = l * 8;
    msg.push(0, 0, 0, 0, (bits >>> 24) & 255, (bits >>> 16) & 255, (bits >>> 8) & 255, bits & 255);
    var W = new Array(64);
    for (var o = 0; o < msg.length; o += 64) {
      for (var t = 0; t < 16; t++) W[t] = (msg[o + t * 4] << 24) | (msg[o + t * 4 + 1] << 16) | (msg[o + t * 4 + 2] << 8) | msg[o + t * 4 + 3];
      for (t = 16; t < 64; t++) {
        var x = W[t - 15], y = W[t - 2];
        var s0 = ((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3);
        var s1 = ((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10);
        W[t] = (W[t - 16] + s0 + W[t - 7] + s1) | 0;
      }
      var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
      for (t = 0; t < 64; t++) {
        var S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        var ch = (e & f) ^ (~e & g);
        var t1 = (h + S1 + ch + SHA_K[t] + W[t]) | 0;
        var S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        var mj = (a & b) ^ (a & c) ^ (b & c);
        var t2 = (S0 + mj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      H[0] = (H[0] + a) | 0; H[1] = (H[1] + b) | 0; H[2] = (H[2] + c) | 0; H[3] = (H[3] + d) | 0;
      H[4] = (H[4] + e) | 0; H[5] = (H[5] + f) | 0; H[6] = (H[6] + g) | 0; H[7] = (H[7] + h) | 0;
    }
    var hex = '';
    for (var i = 0; i < 8; i++) hex += ('00000000' + (H[i] >>> 0).toString(16)).slice(-8);
    return hex;
  }

  /**
   * Подбор nonce порциями, чтобы интерфейс не зависал (ТВ-приставки слабые)
   */
  function anubisSolve(json, done) {
    var data;
    try { data = JSON.parse(json); } catch (e) { return done(null); }
    var ch = data.challenge || {};
    var rules = data.rules || {};
    var diff = parseInt(rules.difficulty, 10) || 4;
    if (!ch.id || !ch.randomData || diff > 8) return done(null);

    var prefix = utf8(ch.randomData);
    var zeros = new Array(diff + 1).join('0');
    var nonce = 0, started = Date.now();

    function chunk() {
      for (var i = 0; i < 3000; i++, nonce++) {
        var hash = sha256hex(prefix.concat(utf8(String(nonce))));
        if (hash.slice(0, diff) === zeros) {
          return done({ id: ch.id, hash: hash, nonce: nonce, elapsed: Math.max(1, Date.now() - started) });
        }
      }
      if (Date.now() - started > 60000) return done(null);
      setTimeout(chunk, 0);
    }
    chunk();
  }

  /* --- cookies Rezka: храним сами, воркер передаёт их туда и обратно --- */

  function rzJar() {
    var j = S('acc_rz_jar', {});
    return j && typeof j === 'object' ? j : {};
  }

  function rzJarMerge(str) {
    if (!str) return;
    var jar = rzJar();
    String(str).split(';').forEach(function (p) {
      var i = p.indexOf('=');
      if (i < 1) return;
      var k = p.slice(0, i).trim(), v = p.slice(i + 1).trim();
      if (!v || v === 'deleted') delete jar[k]; else jar[k] = v;
    });
    Lampa.Storage.set('acc_rz_jar', jar);
  }

  function rzCookie(a) {
    var jar = rzJar();
    if (a && a.cookie) {
      a.cookie.split(';').forEach(function (p) {
        var i = p.indexOf('=');
        if (i > 0) jar[p.slice(0, i).trim()] = p.slice(i + 1).trim();
      });
    }
    jar.dle_user_taken = '1';
    return Object.keys(jar).map(function (k) { return k + '=' + jar[k]; }).join('; ');
  }

  function rzForm(obj) {
    return Object.keys(obj).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]); }).join('&');
  }

  /**
   * Запрос к Rezka через воркер: cookies, редиректы и проверка Anubis
   */
  function rzReq(http, a, o, ok, fail, retried) {
    var url = /^https?:/.test(o.path) ? o.path : RZ_HOST + o.path;
    var headers = { 'x-cookie': rzCookie(a) };
    if (o.ajax) {
      headers['x-requested-with'] = 'XMLHttpRequest';
      headers.accept = 'application/json, text/javascript, */*; q=0.01';
    }
    if (o.referer) headers['x-referer'] = o.referer;
    if (o.body) headers['Content-Type'] = 'application/x-www-form-urlencoded; charset=UTF-8';

    http.req({ url: url, method: o.body ? 'POST' : 'GET', body: o.body || null, headers: headers, proxy: 'own', json: false, timeout: 20000 }, function (text, xhr) {
      if (xhr) rzJarMerge(xhr.getResponseHeader('x-set-cookie'));
      var str = typeof text === 'string' ? text : JSON.stringify(text);

      if (str.indexOf('anubis_challenge') > -1) {
        if (retried) return fail({ msg: 'Rezka не пропускает проверку «не робот». Попробуйте позже.' });
        var m = str.match(/id\s*=\s*["']anubis_challenge["'][^>]*>([\s\S]*?)<\/script>/i);
        if (!m) return fail({ msg: 'Rezka: не удалось пройти проверку' });
        var json = m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&');
        if (Lampa.Noty) Lampa.Noty.show('Rezka: проверка «не робот», подождите…');
        return anubisSolve(json, function (r) {
          if (!r) return fail({ msg: 'Rezka: не удалось пройти проверку' });
          var pass = RZ_HOST + '/.within.website/x/cmd/anubis/api/pass-challenge?id=' + encodeURIComponent(r.id) +
            '&response=' + r.hash + '&nonce=' + r.nonce + '&redir=' + encodeURIComponent(url) + '&elapsedTime=' + r.elapsed;
          http.req({ url: pass, headers: { 'x-cookie': rzCookie(a) }, proxy: 'own', json: false }, function (t2, x2) {
            if (x2) rzJarMerge(x2.getResponseHeader('x-set-cookie'));
            rzReq(http, a, o, ok, fail, true);
          }, function () { rzReq(http, a, o, ok, fail, true); });
        });
      }

      if (/Ошибка доступа/i.test(str) && /error-code/i.test(str)) {
        if (/\(105\)|>105<|\(403\)|>403</.test(str)) return fail({ msg: 'Rezka заблокировала адрес прокси (ошибка 105)' });
        if (/\(101\)|>101</.test(str)) return fail({ msg: 'Аккаунт Rezka заблокирован', auth: true });
        return fail({ msg: 'Rezka: ошибка доступа' });
      }

      if (o.ajax) {
        var j = null;
        try { j = JSON.parse(str); } catch (e) { }
        if (!j) return fail({ msg: 'Rezka ответила непонятно' });
        return ok(j);
      }
      ok(str);
    }, fail);
  }

  /* --- ссылки на видео --- */

  var RZ_TRASH = ['JCQhIUAkJEBeIUAjJCRA', 'QEBAQEAhIyMhXl5e', 'IyMjI14hISMjIUBA', 'Xl5eIUAjIyEhIyM=', 'JCQjISFAIyFAIyM='];

  function b64utf8(s) {
    try { return decodeURIComponent(escape(atob(s))); } catch (e) { return null; }
  }

  function rzDecode(data) {
    data = String(data || '').replace(/\\\//g, '/');
    if (data.charAt(0) !== '#') return data;
    var d = data.slice(2);
    RZ_TRASH.forEach(function (t) { d = d.split('//_//' + t).join(''); });
    var r = b64utf8(d);
    if (r === null) r = b64utf8(d.replace(/\/\/[^/]+_\/\//g, '').split('//_//').join(''));
    return r || data;
  }

  // Подписи Rezka завышены: «1080p» у них — это 720p и т.д. Показываем честное качество, как Lampac
  var RZ_Q = [['4K', '2160p'], ['2160p', '2160p'], ['2K', '1440p'], ['1440p', '1440p'], ['1080p Ultra', '1080p'], ['1080p', '720p'], ['720p', '480p'], ['480p', '360p'], ['360p', '240p']];

  function rzStreams(raw, subs) {
    var data = rzDecode(raw);
    var map = {}, order = [];
    RZ_Q.forEach(function (q) {
      if (map[q[1]]) return;
      var re = new RegExp('\\[' + q[0].replace(/ /g, '\\s') + '\\]([^,\\[]+)');
      var m = data.match(re);
      if (!m) return;
      var link = (m[1].split(' or ')[0].match(/https?:\/\/[^\s,\[]+/) || [])[0];
      if (!link) return;
      link = link.replace(':hls:manifest.m3u8', '');
      map[q[1]] = link;
      order.push(q[1]);
    });
    if (!order.length) return null;

    var subtitles = [];
    if (subs && typeof subs === 'string') {
      var re2 = /\[([^\]]+)\](https?:\/\/[^\s,']+\.vtt)/g, s;
      while ((s = re2.exec(subs))) subtitles.push({ label: s[1], url: s[2] });
    }
    return { url: map[order[0]], quality: map, subtitles: subtitles };
  }

  function rzVoices(html) {
    var re = /<[a-z]+ [^>]*?data-translator_id="([0-9]+)"([^>]*)>([^<]*)(<img title="([^"]+)"[^>]*>)?/g;
    var list = [], seen = {}, m;
    while ((m = re.exec(html))) {
      if (seen[m[1]]) continue;
      seen[m[1]] = 1;
      var name = (m[3] || '').trim();
      if (m[5] && name.toLowerCase().indexOf(m[5].toLowerCase().trim()) === -1) name += (name ? ' ' : '') + '(' + m[5].trim() + ')';
      if (!name || name === '-') name = 'Оригинал';
      var attrs = m[0];
      list.push({
        id: m[1], name: name + (attrs.indexOf('prem_translator') > -1 ? ' · Premium' : ''),
        director: /data-director="1"/.test(attrs) ? 1 : 0,
        camrip: /data-camrip="1"/.test(attrs) ? 1 : 0,
        ads: /data-ads="1"/.test(attrs) ? 1 : 0
      });
    }
    return list;
  }

  var REZKA = {
    id: 'rz',
    name: 'Rezka',
    auth: 'login',
    site: 'https://rezka.ag',
    siteLabel: 'rezka.ag',
    loginLabel: 'Логин или почта',
    about: 'Бесплатный аккаунт — до 720p, Premium — до 1080p Ultra и 4K',

    login: function (http, login, pass, ok, fail) {
      Lampa.Storage.set('acc_rz_jar', {});
      rzReq(http, null, { path: '/ajax/login/', ajax: true, body: rzForm({ login_name: login, login_password: pass, login_not_save: 0 }) }, function (j) {
        var jar = rzJar();
        if (j && j.success && jar.dle_user_id && jar.dle_password) {
          ok({ token: jar.dle_user_id, cookie: 'dle_user_id=' + jar.dle_user_id + '; dle_password=' + jar.dle_password, name: login, plan: '', checked: Date.now() });
        } else {
          fail({ msg: (j && j.message ? String(j.message).replace(/<[^>]+>/g, '') : '') || 'Неверный логин или пароль' });
        }
      }, fail);
    },

    profile: function (http, a, ok) { ok(a); },
    unlink: function () { Lampa.Storage.set('acc_rz_jar', {}); },

    search: function (http, a, movie, query, clarification, ok, fail) {
      var year = movieYear(movie);
      var q = clarification ? query : (origTitle(movie) || query);
      var wantRu = norm(ruTitle(movie)), wantEn = norm(origTitle(movie));

      rzReq(http, a, { path: '/search/?do=search&subaction=search&q=' + encodeURIComponent(q) }, function (html) {
        var parts = html.split('"b-content__inline_item"').slice(1);
        var list = [], hit = null, reserve = null;

        parts.forEach(function (row) {
          var g = row.match(/href="https?:\/\/[^/]+\/([^"]+)">([^<]+)<\/a> ?<div>([0-9]{4})/);
          if (!g) return;
          var name = g[2].trim();
          var info = (row.match(/<div>([0-9]{4}[^<]*)<\/div>/) || [])[1] || g[3];
          list.push({ id: g[1], title: name, info: info });
          var n = norm(name);
          var same = (wantRu && (n === wantRu || (name.indexOf(' / ') > -1 && n.indexOf(wantRu) > -1))) ||
            (wantEn && (n === wantEn || (name.indexOf(' / ') > -1 && n.indexOf(wantEn) > -1)));
          if (same) {
            reserve = reserve || g[1];
            if (!hit && year && parseInt(g[3], 10) === year) hit = g[1];
          }
        });

        if (!clarification && (hit || (reserve && list.length === 1))) return ok({ id: hit || reserve });
        ok({ list: list });
      }, fail);
    },

    view: function (http, a, ctx, state, ok, fail) {
      var cache = ctx.cache;
      var page = RZ_HOST + '/' + String(ctx.id).replace(/^\//, '');

      function embed(cb) {
        if (cache.rz) return cb(cache.rz);
        rzReq(http, a, { path: page }, function (html) {
          var id = (page.match(/\/([0-9]+)-[^/]*\.html/) || [])[1] || (html.match(/data-post_id="([0-9]+)"/) || [])[1];
          var serial = html.indexOf('data-season_id=') > -1;
          var head = html.split('ctrl_token_id')[0];
          var trSection = head.split('translators-list')[1] || '';
          var d = {
            id: id,
            serial: serial,
            favs: (html.match(/id="ctrl_favs" value="([^"]+)"/) || [])[1] || '',
            trs: (html.match(/\.initCDNSeriesEvents\([0-9]+, ([0-9]+),/) || html.match(/\.initCDNMoviesEvents\([0-9]+, ([0-9]+),/) || [])[1] || '',
            voices: rzVoices(trSection || (serial ? html.split('user-network-issues')[0] : ''))
          };
          if (!serial && !d.voices.length) {
            var st = (html.match(/"streams"\s*:\s*"(.*?)"\s*,/) || [])[1];
            var sub = (html.match(/"subtitle"\s*:\s*"([^"]*)"/) || [])[1];
            d.single = st ? rzStreams(st.replace(/\\/g, ''), sub ? sub.replace(/\\/g, '') : '') : null;
          }
          if (html.indexOf('Ожидаем фильм в хорошем качестве') > -1 && !d.voices.length && !d.single) {
            return fail({ msg: 'На Rezka пока только трейлер — фильм ещё не вышел в хорошем качестве', empty: true });
          }
          cache.rz = d;
          cb(d);
        }, fail);
      }

      function ajax(body, cb) {
        rzReq(http, a, { path: '/ajax/get_cdn_series/?t=' + Date.now(), ajax: true, referer: page, body: rzForm(body) }, cb, fail);
      }

      function resolver(body) {
        return function (cb) {
          ajax(body, function (j) {
            if (!j || !j.url || String(j.url).indexOf('false') === 0) return cb(null);
            cb(rzStreams(j.url, j.subtitle));
          });
        };
      }

      embed(function (d) {
        if (!d.serial) {
          if (d.single) return ok({ filters: {}, chosen: {}, items: [{ title: 'Rezka', voice: 'Rezka', quality: Object.keys(d.single.quality)[0], stream: d.single }] });
          if (!d.voices.length) return fail({ msg: 'Rezka не отдаёт видео для этого фильма', empty: true });
          return ok({
            filters: {}, chosen: {},
            items: d.voices.map(function (v) {
              return {
                title: v.name, voice: v.name, quality: '',
                resolve: resolver({ id: d.id, translator_id: v.id, is_camrip: v.camrip, is_ads: v.ads, is_director: v.director, favs: d.favs, action: 'get_movie' })
              };
            })
          });
        }

        var voices = d.voices.length ? d.voices : [{ id: d.trs, name: 'Rezka' }];
        var names = voices.map(function (v) { return v.name; });
        var vi = names.indexOf(state.voice);
        if (vi < 0) {
          vi = 0;
          voices.forEach(function (v, i) { if (v.id === d.trs) vi = i; });
        }
        var voice = voices[vi];
        var key = 'rzEp' + voice.id;

        function build(ep) {
          var seasons = [], sre = /data-tab_id="([0-9]+)"/g, m;
          while ((m = sre.exec(ep.seasons || ''))) if (seasons.indexOf(m[1]) === -1) seasons.push(m[1]);
          if (!seasons.length) return fail({ msg: 'Для этой озвучки нет серий. Выберите другую в «Фильтре».', empty: true });
          var si = Math.min(state.season || 0, seasons.length - 1);
          var s = seasons[si];
          var ere = new RegExp('data-season_id="' + s + '" data-episode_id="([0-9]+)"[^>]*>([^<]+)<', 'g');
          var items = [], seen = {};
          while ((m = ere.exec(ep.episodes || ''))) {
            if (seen[m[1]]) continue;
            seen[m[1]] = 1;
            items.push({
              season: parseInt(s, 10), episode: parseInt(m[1], 10), title: 'Серия ' + m[1], voice: voice.name, quality: '',
              resolve: resolver({ id: d.id, translator_id: voice.id, season: s, episode: m[1], favs: d.favs, action: 'get_stream' })
            });
          }
          ok({
            filters: { voice: names, season: seasons.map(function (x) { return 'Сезон ' + x; }) },
            chosen: { voice: voice.name, season: si },
            items: items
          });
        }

        if (cache[key]) return build(cache[key]);
        ajax({ id: d.id, translator_id: voice.id, favs: d.favs, action: 'get_episodes' }, function (j) {
          if (!j || !j.success) return fail({ msg: (j && j.message) || 'Rezka не отдала список серий', empty: true });
          cache[key] = j;
          build(j);
        });
      });
    }
  };

  var PROVIDERS = [FILMIX, KINOPUB, VOKINO, GETSTV, SAKHTV, REZKA];
  window.acc_providers = PROVIDERS;

  function provider(id) {
    return PROVIDERS.filter(function (p) { return p.id === id; })[0];
  }

  function linkedProviders() {
    return PROVIDERS.filter(function (p) { return getAcc(p.id); });
  }

  // Реальная проверка живости привязки. Возвращает state:
  //  ok — токен рабочий, dead — нужно перепривязать, soft — привязан (без фоновой проверки), unknown — не удалось проверить
  function checkProvider(p, http, cb) {
    var a = getAcc(p.id);
    if (!a) return cb({ state: 'none' });
    var done = false;
    function fin(state, msg) { if (done) return; done = true; cb({ state: state, msg: msg }); }
    try {
      if (p.id === 'fx' || p.id === 'kp') {
        // profile реально дёргает сервис и возвращает null, если привязка не действует
        return p.profile(http, a, function (r) { fin(r === null ? 'dead' : 'ok'); }, function (e) { fin(e && e.auth ? 'dead' : 'unknown', e && e.msg); });
      }
      if (p.id === 'gt') {
        return gtApi(http, a, '/api/movies?skip=0&sort=updated&searchText=a', function () { fin('ok'); }, function (e) { fin(e && e.auth ? 'dead' : 'unknown', e && e.msg); });
      }
      if (p.id === 'sk') {
        return skApi(http, a, '/v2/common/search?query=a&amount=1', function () { fin('ok'); }, function (e) { fin(e && e.auth ? 'dead' : 'unknown', e && e.msg); });
      }
      if (p.id === 'vk') {
        return http.req({ url: vkUrl('/v2/search?name=a&page=1', a), proxy: 'own' }, function (j) { fin(j && j.error ? 'dead' : 'ok'); }, function (e) { fin((e && (e.status === 401 || e.status === 403)) ? 'dead' : 'unknown', e && e.msg); });
      }
      if (p.id === 'rz') {
        var jar = rzJar();
        return fin(jar && jar.dle_user_id && jar.dle_password ? 'soft' : 'dead');
      }
      fin('soft');
    } catch (e) { fin('unknown'); }
  }

  function openCheck(back) {
    var linked = linkedProviders();
    if (!linked.length) { Lampa.Noty.show('Нет привязанных сервисов'); if (back) back(); return; }

    var http = new Http();
    if (Lampa.Loading && Lampa.Loading.start) Lampa.Loading.start(function () { http.clear(); if (Lampa.Loading.stop) Lampa.Loading.stop(); });

    var results = [], left = linked.length;
    linked.forEach(function (p) {
      checkProvider(p, http, function (r) {
        results.push({ p: p, r: r });
        if (--left === 0) show();
      });
    });

    function label(r) {
      if (r.state === 'ok') return '✓ работает';
      if (r.state === 'dead') return '✗ требует перепривязки';
      if (r.state === 'soft') return '✓ привязан (проверка при открытии)';
      return '⚠ не удалось проверить' + (r.msg ? (' — ' + r.msg) : '');
    }

    function show() {
      if (Lampa.Loading && Lampa.Loading.stop) Lampa.Loading.stop();
      results.sort(function (a, b) { return linked.indexOf(a.p) - linked.indexOf(b.p); });
      var enabled = Lampa.Controller.enabled().name;
      Lampa.Select.show({
        title: 'Проверка привязок',
        items: results.map(function (x) {
          return { title: x.p.name, subtitle: label(x.r), p: x.p, dead: x.r.state === 'dead' };
        }),
        onBack: function () { Lampa.Controller.toggle(enabled); if (back) back(); },
        onSelect: function (item) {
          if (item.dead) {
            openLink(item.p, function () { Lampa.Controller.toggle(enabled); if (back) back(); });
          } else {
            Lampa.Controller.toggle(enabled);
            if (back) back();
          }
        }
      });
    }
  }

  function statusText(p) {
    var a = getAcc(p.id);
    if (!a) return 'Не привязан';
    var parts = ['Привязан: ' + (a.name || p.name)];
    if (a.plan) parts.push(a.plan);
    if (a.until) parts.push('до ' + formatDate(a.until) + ' (' + daysLeft(a.until) + ' дн.)');
    return parts.join(' · ');
  }

  /* ===================== ОКНА ПРИВЯЗКИ ===================== */

  var settingsOpen = false;

  function updateSettings() {
    if (settingsOpen && Lampa.Settings && Lampa.Settings.update) {
      try { Lampa.Settings.update(); } catch (e) { }
    }
  }

  function modalButtons(html, list) {
    var box = html.find('.acc-modal__buttons');
    var first = null;
    list.forEach(function (b) {
      if (!b) return;
      var el = $('<div class="acc-button selector"></div>').text(b.title);
      if (b.danger) el.addClass('acc-button--danger');
      onPress(el, b.action);
      box.append(el);
      if (!first || b.focus) first = el;
    });
    return first;
  }

  function linkDone(p, a, onDone) {
    saveAcc(p.id, a);
    hit(p.id, 'link');
    Lampa.Noty.show(p.name + ' привязан' + (a.name ? ': ' + a.name : ''));
    updateSettings();
    if (onDone) onDone(true);
  }

  /**
   * Привязка по коду (Filmix, KinoPub)
   */
  function openCode(p, onDone) {
    var http = new Http();
    var timer, temp = '', code = '', started = 0, closed = false;
    var opener = linkOpener();

    var html = $(
      '<div class="acc-pair">' +
        '<div class="acc-pair__main">' +
          '<div class="acc-step"><b>1.</b> На телефоне или компьютере откройте сайт <span class="acc-site">' + p.siteLabel + '</span> и войдите в свой аккаунт ' + p.name + '.</div>' +
          '<div class="acc-step"><b>2.</b> Введите там этот код:</div>' +
          '<div class="acc-code">• • • • • •</div>' +
          '<div class="acc-step"><b>3.</b> Подтвердите на сайте. Здесь ничего нажимать не нужно — Lampa сама увидит привязку.</div>' +
          '<div class="acc-status">Получаем код…</div>' +
          '<div class="acc-modal__buttons"></div>' +
        '</div>' +
        '<div class="acc-qr"><div class="acc-qr__code"></div><div class="acc-qr__text">Наведите камеру телефона, чтобы открыть сайт</div></div>' +
      '</div>'
    );

    var status = html.find('.acc-status');

    function stop() { clearInterval(timer); timer = null; }

    function close(success) {
      if (closed) return;
      closed = true;
      stop();
      http.clear();
      Lampa.Modal.close();
      if (onDone) onDone(!!success);
    }

    function poll() {
      if (!temp) return;
      if (Date.now() - started > 15 * 60 * 1000) {
        stop();
        status.removeClass('acc-status--wait').text('Код устарел. Нажмите «Новый код».');
        return;
      }
      p.codePoll(http, temp, function (a) {
        if (!a || !timer || closed) return;
        stop();
        saveAcc(p.id, a);
        hit(p.id, 'link');
        closed = true;
        http.clear();
        Lampa.Modal.close();
        linkDone(p, a, onDone);
      });
    }

    function request() {
      stop();
      temp = '';
      code = '';
      http.clear();
      html.find('.acc-code').text('• • • • • •');
      status.removeClass('acc-status--wait').text('Получаем код…');

      p.codeStart(http, function (r) {
        temp = r.temp;
        code = r.user_code;
        started = Date.now();
        html.find('.acc-code').text(code);
        status.addClass('acc-status--wait').text('Ждём подтверждения на сайте…');
        timer = setInterval(poll, (r.interval || 3) * 1000);
      }, function (e) {
        status.text('Не удалось получить код: ' + (e.msg || 'ошибка') + '. Нажмите «Новый код».');
      });
    }

    var focus = modalButtons(html, [
      opener ? { title: 'Открыть сайт', action: function () { opener(p.site); } } : null,
      { title: 'Скопировать код', focus: true, action: function () { if (code) copy(code, 'Код ' + code + ' скопирован'); } },
      { title: 'Новый код', action: request }
    ]);

    var qr = html.find('.acc-qr__code');
    if (Lampa.Utils.qrcode) Lampa.Utils.qrcode(p.site, qr, function () { html.find('.acc-qr').remove(); });
    else html.find('.acc-qr').remove();

    Lampa.Modal.open({
      title: 'Привязка ' + p.name,
      html: html,
      size: 'medium',
      select: focus,
      onBack: function () { close(false); }
    });

    request();
  }

  /**
   * Привязка по логину и паролю (VoKino, GetsTV, SakhTV)
   */
  function openLogin(p, onDone) {
    var http = new Http();
    var login = '', pass = '', busy = false, closed = false;

    var html = $(
      '<div class="acc-pair"><div class="acc-pair__main">' +
        '<div class="acc-step">Войдите в свой аккаунт <b>' + p.name + '</b> (<span class="acc-site">' + p.siteLabel + '</span>).</div>' +
        '<div class="acc-field selector" data-f="login"><div class="acc-field__name">' + (p.loginLabel || 'Логин') + '</div><div class="acc-field__value">не указан</div></div>' +
        '<div class="acc-field selector" data-f="pass"><div class="acc-field__name">Пароль</div><div class="acc-field__value">не указан</div></div>' +
        '<div class="acc-step acc-note">Пароль не сохраняется — Lampa хранит только ключ входа, который выдаёт ' + p.name + '.</div>' +
        '<div class="acc-status"></div>' +
        '<div class="acc-modal__buttons"></div>' +
      '</div></div>'
    );

    var status = html.find('.acc-status');

    function field(name, title, isPass) {
      var el = html.find('[data-f="' + name + '"]');
      onPress(el, function () {
        Lampa.Input.edit({ title: title, value: name === 'login' ? login : pass, free: true, nosave: true, password: isPass }, function (v) {
          v = String(v || '').trim();
          if (name === 'login') login = v; else pass = v;
          el.find('.acc-field__value').text(v ? (isPass ? v.replace(/./g, '•') : v) : 'не указан');
          Lampa.Controller.toggle('modal');
        });
      });
    }

    field('login', p.loginLabel || 'Логин', false);
    field('pass', 'Пароль', true);

    function close(success) {
      if (closed) return;
      closed = true;
      http.clear();
      Lampa.Modal.close();
      if (onDone) onDone(!!success);
    }

    modalButtons(html, [
      {
        title: 'Войти', action: function () {
          if (busy) return;
          if (!login || !pass) return status.text('Заполните ' + (p.loginLabel || 'логин').toLowerCase() + ' и пароль.');
          busy = true;
          status.addClass('acc-status--wait').text('Входим…');
          p.login(http, login, pass, function (a) {
            busy = false;
            closed = true;
            Lampa.Modal.close();
            linkDone(p, a, onDone);
          }, function (e) {
            busy = false;
            status.removeClass('acc-status--wait').text('Не получилось: ' + (e.msg || 'ошибка'));
          });
        }
      },
      { title: 'Отмена', action: function () { close(false); } }
    ]);

    Lampa.Modal.open({
      title: 'Привязка ' + p.name,
      html: html,
      size: 'medium',
      select: html.find('[data-f="login"]'),
      onBack: function () { close(false); }
    });
  }

  function openLink(p, onDone) {
    if (p.auth === 'code') openCode(p, onDone);
    else openLogin(p, onDone);
  }

  function refreshAccount(p, silent, done) {
    var a = getAcc(p.id);
    if (!a) { if (done) done(null); return; }
    var http = new Http();
    p.profile(http, a, function (n) {
      if (n) {
        saveAcc(p.id, n);
        if (!silent) Lampa.Noty.show(p.name + ': ' + statusText(p).replace('Привязан: ', ''));
      } else {
        saveAcc(p.id, {});
        Lampa.Noty.show(p.name + ': привязка больше не действует. Привяжите аккаунт заново.');
      }
      updateSettings();
      if (done) done(n);
    }, function (e) {
      if (!silent) Lampa.Noty.show(p.name + ': ' + (e.msg || 'ошибка'));
      if (done) done(a);
    });
  }

  function unlinkAccount(p) {
    var a = getAcc(p.id);
    if (a && p.unlink) {
      try { p.unlink(new Http(), a); } catch (e) { }
    }
    saveAcc(p.id, {});
    Lampa.Storage.set('acc_uid_' + p.id, '');
    Lampa.Noty.show(p.name + ' отвязан от этого устройства');
    updateSettings();
  }

  /**
   * Окно аккаунта из настроек: привязан — информация и кнопки, нет — привязка
   */
  function openManage(p, back) {
    var a = getAcc(p.id);
    if (!a) return openLink(p, back);

    var rows = ['Аккаунт: <b>' + esc(a.name || p.name) + '</b>'];
    if (a.plan) rows.push('Подписка: <b>' + esc(a.plan) + '</b>');
    if (a.until) rows.push('Действует до: ' + formatDate(a.until) + ' (осталось ' + daysLeft(a.until) + ' дн.)');
    if (p.id === 'fx') rows.push('Макс. качество: <b>' + fxMaxQuality(a) + 'p</b>');

    var html = $(
      '<div class="acc-pair"><div class="acc-pair__main">' +
        '<div class="acc-step">' + rows.join('<br>') + '</div>' +
        '<div class="acc-step acc-note">' + esc(p.about) + '</div>' +
        '<div class="acc-modal__buttons"></div>' +
      '</div></div>'
    );

    function close() {
      Lampa.Modal.close();
      if (back) back();
    }

    var focus = modalButtons(html, [
      { title: 'Обновить статус', action: function () { refreshAccount(p, false); close(); } },
      {
        title: 'Отвязать', danger: true, action: function () {
          unlinkAccount(p);
          close();
          if (p.auth === 'code') Lampa.Noty.show('Чтобы устройство пропало и из списка на сайте, удалите его на ' + p.siteLabel);
        }
      },
      { title: 'Закрыть', focus: true, action: close }
    ]);

    Lampa.Modal.open({ title: p.name, html: html, size: 'small', select: focus, onBack: close });
  }

  /**
   * Окно «Полная версия VSETI»
   */
  var VSETI_TG = 'https://t.me/LampaClick';

  function openVseti(back) {
    var opener = linkOpener();
    var html = $(
      '<div class="acc-pair"><div class="acc-pair__main">' +
        '<div class="acc-step">В полной версии вам откроется всё самое интересное:</div>' +
        '<ul class="acc-list">' +
          '<li><b>Фильмы и сериалы онлайн</b> — десятки источников и озвучек на выбор</li>' +
          '<li><b>Аниме и мультфильмы</b> — любимые тайтлы и мультики для всей семьи</li>' +
          '<li><b>Торренты</b> — смотрите сразу, без скачивания</li>' +
          '<li><b>IPTV</b> — телеканалы прямо в приложении</li>' +
          '<li><b>Высокое качество</b> — Full HD и 4K, где они есть</li>' +
          '<li><b>Продолжение просмотра</b> — на любом вашем устройстве</li>' +
        '</ul>' +
        '<div class="acc-box">Хотите подключиться или остались вопросы? Пишите нам в Telegram — <b>@LampaClick</b>, с радостью поможем!</div>' +
        '<div class="acc-modal__buttons acc-modal__buttons--wide"></div>' +
      '</div>' +
      '<div class="acc-qr"><div class="acc-qr__code"></div><div class="acc-qr__text">Наведите камеру телефона, чтобы открыть Telegram</div></div>' +
      '</div>'
    );

    if (isTV() && Lampa.Utils.qrcode) Lampa.Utils.qrcode(VSETI_TG, html.find('.acc-qr__code'), function () { html.find('.acc-qr').remove(); });
    else html.find('.acc-qr').remove();

    function close() {
      Lampa.Modal.close();
      if (back) back();
    }

    var focus = modalButtons(html, [
      opener ? { title: 'Перейти в Telegram', action: function () { opener(VSETI_TG); } } : null,
      { title: 'Понятно', focus: !opener, action: close }
    ]);

    Lampa.Modal.open({ title: 'Полная версия VSETI', html: html, size: 'medium', select: focus, onBack: close });
  }

  /* ===================== ПЕРЕНОС ПРИВЯЗОК ===================== */

  var TRANSFER_KEYS = ['acc_rz_jar', 'acc_fx_host', 'acc_last', 'acc_open_mode', 'acc_quality', 'acc_failover'];

  function collectExport() {
    var out = { v: VERSION, t: Date.now(), acc: {}, uid: {}, set: {} };
    PROVIDERS.forEach(function (p) {
      var a = S('acc_' + p.id, null);
      if (a && a.token) out.acc[p.id] = a;
      var uid = S('acc_uid_' + p.id, '');
      if (uid) out.uid[p.id] = uid;
    });
    TRANSFER_KEYS.forEach(function (k) {
      var v = S(k, null);
      if (v !== null && v !== '' && v !== undefined) out.set[k] = v;
    });
    return out;
  }

  function applyImport(obj) {
    if (!obj || !obj.acc) return 0;
    var n = 0;
    Object.keys(obj.acc).forEach(function (id) {
      if (provider(id) && obj.acc[id] && obj.acc[id].token) { Lampa.Storage.set('acc_' + id, obj.acc[id]); n++; }
    });
    if (obj.uid) Object.keys(obj.uid).forEach(function (id) { if (provider(id)) Lampa.Storage.set('acc_uid_' + id, obj.uid[id]); });
    if (obj.set) Object.keys(obj.set).forEach(function (k) { if (TRANSFER_KEYS.indexOf(k) > -1) Lampa.Storage.set(k, obj.set[k]); });
    return n;
  }

  function openTransfer(back) {
    var html = $(
      '<div class="acc-pair"><div class="acc-pair__main">' +
        '<div class="acc-step"><b>Перенос привязок</b> на другое устройство — без повторного ввода паролей.</div>' +
        '<div class="acc-step">На <b>этом</b> устройстве нажмите «Получить код» и скопируйте его. На <b>другом</b> устройстве откройте этот же пункт и выберите «Ввести код».</div>' +
        '<div class="acc-code-box" style="display:none;word-break:break-all;background:#15161a;border-radius:.6em;padding:.8em;font-size:.72em;line-height:1.35;max-height:9em;overflow:auto;margin:.6em 0"></div>' +
        '<div class="acc-status"></div>' +
        '<div class="acc-modal__buttons acc-modal__buttons--wide"></div>' +
      '</div></div>'
    );
    var box = html.find('.acc-code-box');
    var status = html.find('.acc-status');
    var currentCode = '';

    function makeCode() {
      var data = collectExport();
      if (!Object.keys(data.acc).length) { status.text('Нет привязанных сервисов для переноса.'); return; }
      try { currentCode = 'ACC1:' + btoa(unescape(encodeURIComponent(JSON.stringify(data)))); }
      catch (e) { status.text('Не удалось собрать код.'); return; }
      box.css('display', 'block').text(currentCode);
      status.text('Код готов. Скопируйте его и вставьте на другом устройстве.');
    }

    function doImport() {
      Lampa.Input.edit({ title: 'Вставьте код переноса', value: '', free: true, nosave: true }, function (v) {
        v = String(v || '').trim();
        Lampa.Controller.toggle('modal');
        if (!v) return;
        var raw = v.indexOf('ACC1:') === 0 ? v.slice(5) : v;
        var obj = null;
        try { obj = JSON.parse(decodeURIComponent(escape(atob(raw)))); } catch (e) { }
        if (!obj) { status.text('Код не распознан. Проверьте, что скопировали его полностью.'); return; }
        var n = applyImport(obj);
        updateSettings();
        status.text(n ? ('Перенесено сервисов: ' + n + '. Можно смотреть.') : 'В коде нет привязок.');
        if (n) Lampa.Noty.show('Привязки перенесены: ' + n);
      });
    }

    function close() { Lampa.Modal.close(); if (back) back(); }

    var focus = modalButtons(html, [
      { title: 'Получить код (с этого устройства)', focus: true, action: makeCode },
      { title: 'Скопировать код', action: function () { if (currentCode) copy(currentCode, 'Код переноса скопирован'); else status.text('Сначала нажмите «Получить код».'); } },
      { title: 'Ввести код (на новом устройстве)', action: doImport },
      { title: 'Закрыть', action: close }
    ]);

    Lampa.Modal.open({ title: 'Перенос привязок', html: html, size: 'medium', select: focus, onBack: close });
  }

  function openHelp(back) {
    var html = $(
      '<div class="acc-pair"><div class="acc-pair__main">' +
        '<div class="acc-step"><b>Что это?</b> Плагин подключает ваши собственные аккаунты онлайн-кинотеатров. Смотреть можно только через свой аккаунт.</div>' +
        '<div class="acc-step"><b>Как привязать:</b> Настройки → Мои аккаунты → выберите сервис.<br>Filmix и KinoPub — по коду: появится код, его нужно ввести на сайте сервиса.<br>VoKino, GetsTV, SakhTV и Rezka — по логину и паролю (пароль не сохраняется).</div>' +
        '<div class="acc-step"><b>Как смотреть:</b> откройте фильм и нажмите кнопку «Мои аккаунты». Сервис, озвучка и сезон меняются в «Фильтре».</div>' +
        '<div class="acc-step"><b>Отвязать:</b> Настройки → Мои аккаунты → сервис → «Отвязать».</div>' +
        '<div class="acc-step acc-note">Вопросы: Telegram @LampaClick</div>' +
      '</div></div>'
    );

    Lampa.Modal.open({
      title: 'Мои аккаунты — как это работает', html: html, size: 'medium',
      onBack: function () { Lampa.Modal.close(); if (back) back(); }
    });
  }

  /* ===================== НАСТРОЙКИ ===================== */

  var ICON = '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><circle cx="12" cy="8" r="4" stroke="currentColor" stroke-width="2"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path d="M17.5 3.5l1.5 1.5 3-3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

  function backToSettings() {
    Lampa.Controller.toggle('settings_component');
  }

  function initSettings() {
    Lampa.SettingsApi.addComponent({ component: 'acc', name: 'Мои аккаунты', icon: ICON });

    Lampa.SettingsApi.addParam({
      component: 'acc', param: { name: 'acc_title_services', type: 'title' }, field: { name: 'Сервисы' }
    });

    if (SHOW_VSETI) Lampa.SettingsApi.addParam({
      component: 'acc',
      param: { name: 'acc_vseti', type: 'button' },
      field: { name: 'Vseti.click', description: 'Все источники сразу, без своих аккаунтов' },
      onRender: function (item) {
        item.find('.settings-param__name').html('Vseti.click <span class="acc-badge acc-badge--vseti">полная версия</span>');
      },
      onChange: function () { openVseti(backToSettings); }
    });

    PROVIDERS.forEach(function (p) {
      Lampa.SettingsApi.addParam({
        component: 'acc',
        param: { name: 'acc_p_' + p.id, type: 'button' },
        field: { name: p.name, description: statusText(p) },
        onRender: function (item) {
          var linked = !!getAcc(p.id);
          item.find('.settings-param__descr').text(statusText(p));
          item.find('.settings-param__name').html(esc(p.name) + ' <span class="acc-badge' + (linked ? ' acc-badge--on' : '') + '">' + (linked ? 'привязан' : (p.auth === 'code' ? 'по коду' : 'логин и пароль')) + '</span>');
        },
        onChange: function () { openManage(p, backToSettings); }
      });
    });

    Lampa.SettingsApi.addParam({
      component: 'acc', param: { name: 'acc_title_view', type: 'title' }, field: { name: 'Просмотр' }
    });

    Lampa.SettingsApi.addParam({
      component: 'acc',
      param: { name: 'acc_open_mode', type: 'select', values: { auto: 'Автоматически', ask: 'Спрашивать', last: 'Последний сервис' }, default: 'auto' },
      field: { name: 'Кнопка «Мои аккаунты»', description: 'Что делать при нажатии, когда привязано несколько сервисов' }
    });

    Lampa.SettingsApi.addParam({
      component: 'acc',
      param: { name: 'acc_quality', type: 'select', values: { max: 'Максимальное', '1080': 'до 1080p', '720': 'до 720p' }, default: 'max' },
      field: { name: 'Качество по умолчанию', description: 'С какого качества запускать; в плеере можно переключить' }
    });

    Lampa.SettingsApi.addParam({
      component: 'acc',
      param: { name: 'acc_failover', type: 'select', values: { '0': 'Выключено', '1': 'Включено' }, default: '0' },
      field: { name: 'Запасной источник', description: 'Если выбранный сервис не открыл фильм — автоматически пробовать следующий привязанный' }
    });

    Lampa.SettingsApi.addParam({
      component: 'acc', param: { name: 'acc_title_tools', type: 'title' }, field: { name: 'Обслуживание' }
    });

    Lampa.SettingsApi.addParam({
      component: 'acc', param: { name: 'acc_check', type: 'button' },
      field: { name: 'Проверить привязки', description: 'Проверить, живы ли токены всех сервисов' },
      onChange: function () { openCheck(backToSettings); }
    });

    Lampa.SettingsApi.addParam({
      component: 'acc', param: { name: 'acc_transfer', type: 'button' },
      field: { name: 'Перенос привязок', description: 'Перенести аккаунты на другое устройство по коду' },
      onChange: function () { openTransfer(backToSettings); }
    });

    Lampa.SettingsApi.addParam({
      component: 'acc', param: { name: 'acc_help', type: 'button' }, field: { name: 'Как это работает' },
      onChange: function () { openHelp(backToSettings); }
    });

    Lampa.Settings.listener.follow('open', function (e) {
      settingsOpen = e.name === 'acc';
    });
  }

  /* ===================== ЭКРАН ПРОСМОТРА ===================== */

  function component(object) {
    var http = new Http();
    var scroll = new Lampa.Scroll({ mask: true, over: true });
    var files = new Lampa.Explorer(object);
    var filter = new Lampa.Filter(object);
    var images = [];
    var last, initialized, destroyed;

    var movie = object.movie || {};
    var serial = isSerial(movie);
    var orig = origTitle(movie);
    var prov = provider(object.acc_provider) || linkedProviders()[0] || FILMIX;
    var ctx = { id: null, cache: {}, serial: serial };
    var choice;

    var FILTER_NAMES = { source: 'Источник', voice: 'Озвучка', season: 'Сезон' };

    function choiceKey() { return 'acc_choice_' + prov.id; }

    function loadChoice() {
      var all = Lampa.Storage.cache(choiceKey(), 3000, {});
      var c = all[movie.id] || {};
      return { source: c.source || '', voice: c.voice || '', season: c.season || 0, episodes_view: c.episodes_view || {}, movie_view: c.movie_view || '' };
    }

    function saveChoice() {
      var all = Lampa.Storage.cache(choiceKey(), 3000, {});
      all[movie.id] = choice;
      Lampa.Storage.set(choiceKey(), all);
    }

    choice = loadChoice();
    Lampa.Storage.set('acc_last', prov.id);

    // Автопереход на запасной источник (если включено в настройках)
    function failover() {
      if (S('acc_failover', '0') !== '1') return false;
      var tried = object.acc_tried && object.acc_tried.length ? object.acc_tried.slice() : [prov.id];
      if (tried.indexOf(prov.id) === -1) tried.push(prov.id);
      var next = linkedProviders().filter(function (p) { return tried.indexOf(p.id) === -1; })[0];
      if (!next) return false;
      Lampa.Noty.show('Пробуем другой источник: ' + next.name);
      Lampa.Activity.replace({
        url: '', title: 'Мои аккаунты', component: COMPONENT,
        search: ruTitle(movie) || orig, movie: movie,
        acc_provider: next.id, acc_tried: tried.concat(next.id),
        clarification: false, page: 1
      });
      return true;
    }

    this.create = function () { return this.render(); };
    this.render = function () { return files.render(); };

    this.initialize = function () {
      var _this = this;

      filter.onSearch = function (value) {
        Lampa.Activity.replace({ search: value, clarification: true, acc_provider: prov.id });
      };
      filter.onBack = function () { _this.start(); };
      filter.onSelect = function (type, a, b) {
        if (type !== 'filter') return;
        if (a.stype === 'service') {
          Lampa.Select.close();
          if (b.provider && b.provider !== prov.id) {
            Lampa.Activity.replace({ acc_provider: b.provider, clarification: false, search: ruTitle(movie) });
          } else if (b.link) {
            setTimeout(function () {
              chooseToLink(function () { _this.buildService(); _this.start(); });
            }, 10);
          } else _this.start();
          return;
        }
        if (a.reset) {
          choice.source = ''; choice.voice = ''; choice.season = 0;
        } else if (a.stype === 'season') choice.season = b.index;
        else if (a.stype) choice[a.stype] = b.title;
        saveChoice();
        _this.open();
      };

      if (filter.addButtonBack) filter.addButtonBack();

      files.appendFiles(scroll.render());
      files.appendHead(filter.render());
      scroll.body().addClass('torrent-list');
      scroll.minus(files.render().find('.explorer__files-head'));

      this.buildService();
      this.search();
    };

    function serviceItem() {
      var items = linkedProviders().map(function (p) {
        return { title: p.name, provider: p.id, selected: p.id === prov.id };
      });
      items.push({ title: '+ Привязать ещё аккаунт', link: true });
      return { title: 'Сервис', subtitle: prov.name, stype: 'service', items: items };
    }

    // переключатель сервиса живёт в «Фильтре», кнопку «Сортировать» Lampa скрывает сама
    this.buildService = function () {
      filter.set('sort', []);
      filter.set('filter', [serviceItem()]);
      filter.chosen('filter', ['Сервис: ' + prov.name]);
    };

    this.loading = function (on) {
      if (on) this.activity.loader(true);
      else {
        this.activity.loader(false);
        this.activity.toggle();
      }
    };

    this.reset = function () {
      last = false;
      images.forEach(function (img) { img.onload = img.onerror = null; img.src = ''; });
      images = [];
      scroll.clear();
      if (scroll.reset) scroll.reset();
    };

    this.message = function (title, text, buttons) {
      this.reset();
      var html = $('<div class="acc-empty"><div class="acc-empty__title"></div><div class="acc-empty__text"></div><div class="acc-empty__buttons"></div></div>');
      html.find('.acc-empty__title').text(title);
      html.find('.acc-empty__text').html(text || '');
      (buttons || []).forEach(function (b) {
        var el = $('<div class="acc-button selector"></div>').text(b.title);
        onPress(el, b.action);
        el.on('hover:focus', function (e) { last = e.target; });
        html.find('.acc-empty__buttons').append(el);
      });
      scroll.append(html);
      this.loading(false);
    };

    this.fail = function (e) {
      var _this = this;
      if (e && (e.auth || e.status === 401)) {
        saveAcc(prov.id, {});
        return this.message('Аккаунт ' + prov.name + ' больше не действует', 'Похоже, привязку отменили на сайте или закончилась подписка. Привяжите аккаунт заново.', [
          { title: 'Привязать заново', action: function () { openLink(prov, function (ok) { if (ok) _this.search(); else _this.start(); }); } }
        ]);
      }
      if (!(e && e.empty)) hit(prov.id, 'fail');
      if (failover()) return;
      var report = { title: 'Сообщить о проблеме', action: function () { sendReport(prov.id, movie, null, function (ok) { Lampa.Noty.show(ok ? 'Спасибо! Мы получили сообщение о проблеме' : 'Не удалось отправить'); }); } };
      if (e && e.empty) {
        return this.message('Нет видео', esc(e.msg), [
          { title: 'Уточнить поиск', action: function () { filter.show('Фильтр', 'filter'); } },
          report
        ]);
      }
      this.message(prov.name + ' не ответил', esc((e && e.msg) || 'Попробуйте ещё раз немного позже.'), [
        { title: 'Повторить', action: function () { _this.search(); } },
        report
      ]);
    };

    /* ---------- поиск ---------- */

    this.search = function () {
      var _this = this;
      var a = getAcc(prov.id);

      this.buildService();

      if (!a) {
        return this.message('Аккаунт ' + prov.name + ' не привязан', 'Смотреть можно только со своим аккаунтом. Привяжите его — это займёт минуту.', [
          { title: 'Привязать ' + prov.name, action: function () { openLink(prov, function (ok) { if (ok) _this.search(); else _this.start(); }); } }
        ]);
      }

      if (object.acc_resolved_id && !object.clarification) {
        ctx.id = object.acc_resolved_id;
        object.acc_resolved_id = null;
        return this.open();
      }

      this.activity.loader(true);
      http.clear();
      ctx.cache = {};

      var query = object.search || ruTitle(movie) || orig;

      prov.search(http, a, movie, query, !!object.clarification, function (r) {
        if (destroyed) return;
        if (r.id) {
          ctx.id = r.id;
          _this.open();
        } else if (r.list && r.list.length) _this.similars(r.list);
        else { if (failover()) return; _this.message('Ничего не найдено', 'На ' + prov.name + ' нет «' + esc(query) + '». Уточните название через «Поиск» или выберите другой источник.', []); }
      }, function (e) {
        if (!destroyed) _this.fail(e);
      });
    };

    this.similars = function (list) {
      var _this = this;
      this.reset();

      list.forEach(function (c) {
        var item = Lampa.Template.get('acc_folder', { title: esc(c.title), info: esc(c.info || '') });
        item.on('hover:enter', function () {
          ctx.id = c.id;
          ctx.cache = {};
          _this.activity.loader(true);
          _this.open();
        }).on('hover:focus', function (e) {
          last = e.target;
          scroll.update($(e.target), true);
        });
        scroll.append(item);
      });

      filter.chosen('filter', [prov.name, 'Выберите вариант']);
      this.loading(false);
    };

    /* ---------- просмотр ---------- */

    this.open = function () {
      var _this = this;
      var a = getAcc(prov.id);
      if (!a) return this.search();

      this.activity.loader(true);

      prov.view(http, a, ctx, choice, function (v) {
        if (destroyed) return;
        if (!v.items.length) return _this.fail({ empty: true, msg: 'Для выбранной озвучки нет серий. Выберите другую в «Фильтре».' });
        _this.buildFilter(v);
        _this.draw(v.items);
        _this.loading(false);
      }, function (e) {
        if (!destroyed) _this.fail(e);
      });
    };

    this.buildFilter = function (v) {
      var select = [{ title: 'Сбросить фильтр', reset: true }, serviceItem()];
      var chosen = [prov.name];

      ['source', 'voice', 'season'].forEach(function (k) {
        var list = v.filters[k];
        if (!list || !list.length) return;
        var cur = k === 'season' ? list[v.chosen.season] : v.chosen[k];
        select.push({
          title: FILTER_NAMES[k],
          subtitle: cur,
          stype: k,
          items: list.map(function (name, i) { return { title: name, index: i, selected: name === cur }; })
        });
        if (cur) chosen.push(k === 'season' ? cur : FILTER_NAMES[k] + ': ' + cur);
      });

      if (v.chosen.source) choice.source = v.chosen.source;
      if (v.chosen.voice) choice.voice = v.chosen.voice;
      if (typeof v.chosen.season === 'number') choice.season = v.chosen.season;
      saveChoice();

      filter.set('filter', select);
      filter.chosen('filter', chosen);
    };

    this.getEpisodes = function (season, call) {
      if (!serial || typeof movie.id !== 'number' || !season) return call([]);
      var net = new Lampa.Reguest();
      var url = Lampa.TMDB.api('tv/' + movie.id + '/season/' + season + '?api_key=' + Lampa.TMDB.key() + '&language=' + S('language', 'ru'));
      net.timeout(8000);
      net['native'](url, function (json) { call((json && json.episodes) || []); }, function () { call([]); });
    };

    this.draw = function (items) {
      var _this = this;
      this.reset();

      this.getEpisodes(items[0].season, function (tmdb) {
        if (destroyed) return;

        var viewed = Lampa.Storage.cache('online_view', 5000, []);
        var focusEl = null;

        items.forEach(function (el) {
          var ep = serial && el.episode ? tmdb.filter(function (e) { return e.episode_number == el.episode; })[0] : null;
          var hash_timeline = Lampa.Utils.hash(el.season ? [el.season, el.episode, orig].join('') : orig);
          var hash_view = Lampa.Utils.hash(el.season ? [el.season, el.episode, orig, el.voice].join('') : orig + el.voice);
          var runtime = ep && ep.runtime ? ep.runtime : movie.runtime;
          var info = [];
          if (ep && ep.air_date) info.push(Lampa.Utils.parseTime(ep.air_date).full);
          if (el.season && el.voice) info.push(el.voice);

          var title = el.title;
          if (ep && ep.name && /^Серия \d+$/.test(el.title)) title = el.episode + '. ' + ep.name;

          var html = Lampa.Template.get('acc_item', {
            title: esc(title),
            time: runtime ? Lampa.Utils.secondsToTime(runtime * 60, true) : '',
            info: esc(info.join(' ● ')),
            quality: esc(el.quality || '')
          });

          el.timeline = Lampa.Timeline.view(hash_timeline);
          html.find('.acc-item__timeline').append(Lampa.Timeline.render(el.timeline));

          var imgBox = html.find('.acc-item__img');
          var still = ep ? ep.still_path : movie.backdrop_path;
          if (serial && el.episode) imgBox.append('<div class="acc-item__num">' + ('0' + el.episode).slice(-2) + '</div>');

          if (still) {
            var img = html.find('img')[0];
            img.onload = function () { imgBox.addClass('acc-item__img--loaded'); };
            img.onerror = function () { img.src = './img/img_broken.svg'; };
            img.src = Lampa.TMDB.image('t/p/w300' + still);
            images.push(img);
          }

          function markViewed() {
            if (!html.find('.acc-item__viewed').length) {
              imgBox.append('<div class="acc-item__viewed">' + Lampa.Template.get('icon_viewed', {}, true) + '</div>');
            }
          }

          if (viewed.indexOf(hash_view) !== -1) markViewed();
          if (el.season ? choice.episodes_view[el.season] == el.episode : choice.movie_view == hash_view) focusEl = html[0];

          el.mark = function () {
            var v = Lampa.Storage.cache('online_view', 5000, []);
            if (v.indexOf(hash_view) === -1) { v.push(hash_view); Lampa.Storage.set('online_view', v); }
            markViewed();
            if (el.season) choice.episodes_view[el.season] = el.episode;
            else choice.movie_view = hash_view;
            saveChoice();
          };

          el.unmark = function () {
            var v = Lampa.Storage.cache('online_view', 5000, []);
            Lampa.Arrays.remove(v, hash_view);
            Lampa.Storage.set('online_view', v);
            html.find('.acc-item__viewed').remove();
          };

          html.on('hover:enter', function () {
            try { if (movie.id) Lampa.Favorite.add('history', movie, 100); } catch (eFav) { }
            try { _this.play(el, items); }
            catch (ePlay) { Lampa.Noty.show('Ошибка запуска: ' + String((ePlay && ePlay.message) || ePlay)); }
          }).on('hover:focus', function (e) {
            last = e.target;
            scroll.update($(e.target), true);
          }).on('hover:long', function () {
            _this.menu(el);
          });

          scroll.append(html);
        });

        if (focusEl) last = focusEl;

        // Как в рабочем fx.js — безусловно включаем контроллер content, чтобы строки
        // (в т.ч. серий, которые дорисовываются асинхронно) стали кликабельными.
        Lampa.Controller.enable('content');
      });
    };

    function resolveStream(el, cb) {
      if (el.stream) return cb(el.stream);
      if (!el.resolve) return cb(null);
      el.resolve(function (st) {
        if (st) el.stream = st;
        cb(st);
      });
    }

    function playerItem(el, st) {
      var p = {
        title: (ruTitle(movie) || orig) + (el.season ? ' — S' + el.season + 'E' + el.episode : '') + (el.voice ? ' (' + el.voice + ')' : ''),
        timeline: el.timeline,
        callback: el.mark
      };
      if (st) {
        p.url = preferredUrl(st);
        if (st.quality && Object.keys(st.quality).length) p.quality = st.quality;
        if (st.subtitles && st.subtitles.length) p.subtitles = st.subtitles;
      }
      return p;
    }

    this.play = function (el, items) {
      var loading = Lampa.Loading && Lampa.Loading.start;
      if (!el.stream && loading) Lampa.Loading.start(function () { Lampa.Loading.stop(); });

      resolveStream(el, function (st) {
        if (loading && Lampa.Loading.stop) Lampa.Loading.stop();
        if (!st || !st.url) { hit(prov.id, 'fail'); if (failover()) return; return Lampa.Noty.show('Не удалось получить ссылку на видео'); }

        // Запуск один в один как в рабочем fx.js: first — отдельный объект,
        // плейлист — новые объекты на каждую серию (title, url, quality, timeline, callback).
        var first = playerItem(el, st);
        var playlist = [];

        if (el.season) {
          items.forEach(function (it) {
            var p = playerItem(it, it === el ? st : it.stream);
            if (!p.url) {
              p.url = function (call) {
                resolveStream(it, function (s) {
                  var full = playerItem(it, s);
                  p.url = full.url || '';
                  if (full.quality) p.quality = full.quality;
                  if (full.subtitles) p.subtitles = full.subtitles;
                  call();
                });
              };
            }
            playlist.push(p);
          });
        } else {
          playlist.push(first);
        }

        if (playlist.length > 1) first.playlist = playlist;

        hit(prov.id, 'play');

        try {
          Lampa.Player.play(first);
          Lampa.Player.playlist(playlist);
        } catch (ePl) {
          Lampa.Noty.show('Ошибка плеера: ' + String((ePl && ePl.message) || ePl));
        }
        el.mark();
      });
    };

    this.menu = function (el) {
      var enabled = Lampa.Controller.enabled().name;
      Lampa.Select.show({
        title: 'Действие',
        items: [
          { title: 'Снять отметку «просмотрено»', action: 'unmark' },
          { title: 'Копировать ссылку на видео', action: 'copy' },
          { title: 'Сообщить о проблеме', action: 'report' }
        ],
        onBack: function () { Lampa.Controller.toggle(enabled); },
        onSelect: function (a) {
          Lampa.Controller.toggle(enabled);
          if (a.action === 'unmark') el.unmark();
          if (a.action === 'copy') {
            resolveStream(el, function (st) {
              if (st && st.url) copy(st.url, 'Ссылка скопирована');
              else Lampa.Noty.show('Не удалось получить ссылку');
            });
          }
          if (a.action === 'report') {
            sendReport(prov.id, movie, el, function (ok) {
              Lampa.Noty.show(ok ? 'Спасибо! Мы получили сообщение о проблеме' : 'Не удалось отправить сообщение');
            });
          }
        }
      });
    };

    /* ---------- навигация ---------- */

    this.start = function () {
      if (Lampa.Activity.active().activity !== this.activity) return;

      if (!initialized) {
        initialized = true;
        this.initialize();
      }

      if (Lampa.Background && Lampa.Utils.cardImgBackgroundBlur) Lampa.Background.immediately(Lampa.Utils.cardImgBackgroundBlur(movie));

      Lampa.Controller.add('content', {
        toggle: function () {
          Lampa.Controller.collectionSet(scroll.render(), files.render());
          Lampa.Controller.collectionFocus(last || false, scroll.render());
        },
        up: function () {
          if (Navigator.canmove('up')) Navigator.move('up');
          else Lampa.Controller.toggle('head');
        },
        down: function () { Navigator.move('down'); },
        right: function () {
          if (Navigator.canmove('right')) Navigator.move('right');
          else filter.show('Фильтр', 'filter');
        },
        left: function () {
          if (Navigator.canmove('left')) Navigator.move('left');
          else Lampa.Controller.toggle('menu');
        },
        back: this.back
      });

      Lampa.Controller.toggle('content');
    };

    this.back = function () { Lampa.Activity.backward(); };
    this.pause = function () { };
    this.stop = function () { };

    this.destroy = function () {
      destroyed = true;
      http.clear();
      images.forEach(function (img) { img.onload = img.onerror = null; img.src = ''; });
      files.destroy();
      scroll.destroy();
    };
  }

  /* ===================== КНОПКА В КАРТОЧКЕ ===================== */

  function openOnline(movie, providerId, resolvedId) {
    Lampa.Activity.push({
      url: '',
      title: 'Мои аккаунты',
      component: COMPONENT,
      search: movie.title || movie.name,
      movie: movie,
      acc_provider: providerId,
      acc_resolved_id: resolvedId || null,
      page: 1
    });
  }

  // Отправка жалобы на источник (без личных данных) на свой воркер
  function sendReport(provId, movie, el, done) {
    var body = {
      service: provId,
      title: String(ruTitle(movie) || origTitle(movie) || '').slice(0, 120),
      year: movieYear(movie) || '',
      episode: el && el.season ? ('S' + el.season + 'E' + el.episode) : '',
      quality: el ? (el.quality || '') : '',
      platform: platformName(),
      version: VERSION
    };
    var http = new Http();
    http.req({ url: ownProxy() + 'report', method: 'POST', body: body, proxy: false, json: false },
      function () { if (done) done(true); },
      function () { if (done) done(false); });
  }

  // Авто-выбор: по очереди ищем фильм в привязанных сервисах и открываем первый, где он точно есть
  function openAuto(movie) {
    var linked = linkedProviders();
    if (!linked.length) return chooseToLink(null, function (p) { openOnline(movie, p.id); });

    // последний использованный — первым
    var lastId = S('acc_last', '');
    linked.sort(function (a, b) { return (b.id === lastId) - (a.id === lastId); });

    Lampa.Noty.show('Ищем источник…');
    var query = ruTitle(movie) || origTitle(movie);

    (function next(i) {
      if (i >= linked.length) {
        var p = provider(lastId);
        if (!p || !getAcc(p.id)) p = linked[0];
        return openOnline(movie, p.id);
      }
      var prov = linked[i];
      var http = new Http();
      try {
        prov.search(http, getAcc(prov.id), movie, query, false, function (r) {
          if (r && r.id) return openOnline(movie, prov.id, r.id);
          next(i + 1);
        }, function () { next(i + 1); });
      } catch (e) { next(i + 1); }
    })(0);
  }

  /**
   * Окно «какой аккаунт привязать»
   */
  var VSETI_ITEM = { title: 'Vseti.click', subtitle: 'полная версия — все источники сразу', vseti: true };

  function chooseToLink(back, after) {
    var enabled = Lampa.Controller.enabled().name;
    Lampa.Select.show({
      title: 'Какой аккаунт привязать?',
      items: (SHOW_VSETI ? [VSETI_ITEM] : []).concat(PROVIDERS.map(function (p) {
        return { title: p.name, subtitle: getAcc(p.id) ? 'уже привязан' : (p.auth === 'code' ? 'по коду на сайте' : 'по логину и паролю'), p: p };
      })),
      onBack: function () { Lampa.Controller.toggle(enabled); if (back) back(); },
      onSelect: function (item) {
        if (item.vseti) {
          return openVseti(function () {
            Lampa.Controller.toggle(enabled);
            if (back) back();
          });
        }
        openLink(item.p, function (ok) {
          if (ok && after) after(item.p);
          else {
            Lampa.Controller.toggle(enabled);
            if (back) back();
          }
        });
      }
    });
  }

  function onButton(movie) {
    var linked = linkedProviders();
    var enabled = Lampa.Controller.enabled().name;

    if (!linked.length) {
      return chooseToLink(null, function (p) { openOnline(movie, p.id); });
    }

    var mode = S('acc_open_mode', 'auto');

    var lastId = S('acc_last', '');
    var p = provider(lastId);
    if (!p || !getAcc(p.id)) p = linked[0];

    if (linked.length === 1) return openOnline(movie, p.id);
    if (mode === 'auto') return openAuto(movie);
    if (mode === 'last') return openOnline(movie, p.id);

    Lampa.Select.show({
      title: 'Где смотреть?',
      items: (SHOW_VSETI ? [VSETI_ITEM] : []).concat(linked.map(function (x) {
        return { title: x.name, subtitle: x.id === p.id ? 'в прошлый раз' : '', p: x };
      })),
      onBack: function () { Lampa.Controller.toggle(enabled); },
      onSelect: function (item) {
        if (item.vseti) return openVseti(function () { Lampa.Controller.toggle(enabled); });
        openOnline(movie, item.p.id);
      }
    });
  }

  var BUTTON =
    '<div class="full-start__button selector view--accounts" data-subtitle="Мои аккаунты ' + VERSION + '">' +
      ICON + '<span>Мои аккаунты</span>' +
    '</div>';

  function initButton() {
    Lampa.Listener.follow('full', function (e) {
      if (e.type !== 'complite') return;
      var render = e.object.activity.render();
      if (render.find('.view--accounts').length) return;

      var btn = $(BUTTON);
      btn.on('hover:enter', function () { onButton(e.data.movie); });

      var torrent = render.find('.view--torrent');
      if (torrent.length) torrent.after(btn);
      else render.find('.full-start-new__buttons, .full-start__buttons').first().append(btn);
    });
  }

  /* ===================== ШАБЛОНЫ И СТИЛИ ===================== */

  function initTemplates() {
    Lampa.Template.add('acc_item',
      '<div class="acc-item selector">' +
        '<div class="acc-item__img"><img alt=""></div>' +
        '<div class="acc-item__body">' +
          '<div class="acc-item__head"><div class="acc-item__title">{title}</div><div class="acc-item__time">{time}</div></div>' +
          '<div class="acc-item__timeline"></div>' +
          '<div class="acc-item__foot"><div class="acc-item__info">{info}</div><div class="acc-item__quality">{quality}</div></div>' +
        '</div>' +
      '</div>');

    Lampa.Template.add('acc_folder',
      '<div class="acc-item acc-item--folder selector">' +
        '<div class="acc-item__folder"><svg viewBox="0 0 128 112" fill="none" xmlns="http://www.w3.org/2000/svg"><rect y="20" width="128" height="92" rx="13" fill="white"/><path d="M30 8h68c-2-4.7-6.6-8-12-8H42c-5.4 0-10 3.3-12 8Z" fill="white" fill-opacity=".23"/><rect x="11" y="8" width="106" height="76" rx="13" fill="white" fill-opacity=".51"/></svg></div>' +
        '<div class="acc-item__body"><div class="acc-item__title">{title}</div><div class="acc-item__info">{info}</div></div>' +
      '</div>');

    var css =
      '.acc-item{position:relative;display:flex;border-radius:.3em;background:rgba(0,0,0,.3)}' +
      '.acc-item+.acc-item{margin-top:1.5em}' +
      '.acc-item.focus::after{content:"";position:absolute;top:-.6em;left:-.6em;right:-.6em;bottom:-.6em;border-radius:.7em;border:solid .3em #fff;pointer-events:none}' +
      '.acc-item__img{position:relative;width:13em;min-height:8.2em;flex-shrink:0;border-radius:.3em;overflow:hidden;background:rgba(255,255,255,.05)}' +
      '.acc-item__img>img{position:absolute;top:0;left:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity .3s}' +
      '.acc-item__img--loaded>img{opacity:1}' +
      '.acc-item__num{position:absolute;top:0;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;font-size:2em;text-shadow:0 0 .5em rgba(0,0,0,.8)}' +
      '.acc-item__viewed{position:absolute;top:1em;left:1em;background:rgba(0,0,0,.45);border-radius:100%;padding:.25em;font-size:.76em}' +
      '.acc-item__viewed>svg{width:1.5em!important;height:1.5em!important}' +
      '.acc-item__body{flex-grow:1;padding:1.2em;line-height:1.3;min-width:0}' +
      '.acc-item__head,.acc-item__foot{display:flex;justify-content:space-between;align-items:center}' +
      '.acc-item__title{font-size:1.7em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.acc-item__time{padding-left:2em;white-space:nowrap}' +
      '.acc-item__timeline{margin:.8em 0}' +
      '.acc-item__timeline>.time-line{display:block!important}' +
      '.acc-item__info{opacity:.7;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.acc-item__quality{padding-left:1em;white-space:nowrap}' +
      '.acc-item__folder{padding:1em;flex-shrink:0}.acc-item__folder>svg{width:4.4em;height:4.4em}' +
      '.acc-item--folder .acc-item__info{margin-top:.6em}' +
      '@media screen and (max-width:480px){.acc-item__img{width:7em;min-height:6em}.acc-item__title{font-size:1.3em}.acc-item__body{padding:.8em 1em}}' +
      '.acc-empty{line-height:1.4;padding:1em 0}.acc-empty__title{font-size:2em;margin-bottom:.6em}.acc-empty__text{opacity:.75;margin-bottom:1.4em;font-size:1.1em}' +
      '.acc-button{display:inline-block;background:rgba(255,255,255,.12);padding:.6em 1.3em;border-radius:.3em;font-size:1.1em;margin:0 .8em .8em 0}' +
      '.acc-button.focus{background:#fff;color:#000}' +
      '.acc-button--danger{background:rgba(231,76,60,.35)}' +
      '.acc-pair{display:flex;gap:2em;align-items:flex-start;line-height:1.45}' +
      '.acc-pair__main{flex-grow:1;min-width:0}' +
      '.acc-step{margin-bottom:.9em;font-size:1.1em}' +
      '.acc-note{opacity:.7;font-size:1em}' +
      '.acc-site{font-weight:600;white-space:nowrap}' +
      '.acc-code{font-size:3em;font-weight:700;letter-spacing:.15em;text-align:center;padding:.3em;margin:0 0 .5em;background:rgba(255,255,255,.08);border-radius:.25em;font-family:monospace}' +
      '.acc-status{opacity:.85;margin:.4em 0 1.2em;min-height:1em}' +
      '.acc-status--wait::before{content:"";display:inline-block;width:.7em;height:.7em;margin-right:.6em;border-radius:50%;background:#4cd964;animation:acc-pulse 1.2s infinite}' +
      '@keyframes acc-pulse{0%,100%{opacity:1}50%{opacity:.2}}' +
      '.acc-qr{width:12em;flex-shrink:0;text-align:center}' +
      '.acc-qr__code{background:#fff;border-radius:.4em;padding:.4em}.acc-qr__code svg{width:100%;height:auto;display:block}' +
      '.acc-qr__text{font-size:.85em;opacity:.7;margin-top:.5em}' +
      '@media screen and (max-width:600px){.acc-pair{flex-direction:column}.acc-qr{display:none}}' +
      '.acc-field{display:flex;justify-content:space-between;align-items:center;padding:.8em 1em;margin-bottom:.8em;background:rgba(255,255,255,.08);border-radius:.3em;font-size:1.1em}' +
      '.acc-field.focus{background:#fff;color:#000}' +
      '.acc-field__value{opacity:.75;margin-left:1em;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
      '.acc-badge{display:inline-block;font-size:.65em;padding:.15em .5em;margin-left:.6em;border-radius:.3em;background:rgba(255,255,255,.12);vertical-align:middle}' +
      '.acc-badge--on{background:rgba(76,217,100,.3)}' +
      '.acc-badge--vseti{background:linear-gradient(90deg,rgba(155,89,182,.55),rgba(52,152,219,.55))}' +
      '.acc-list{list-style:none;padding:0;margin:0 0 1.2em}' +
      '.acc-list li{position:relative;padding-left:1.4em;margin-bottom:.7em;font-size:1.05em;opacity:.9}' +
      '.acc-list li::before{content:"";position:absolute;left:0;top:.45em;width:.55em;height:.55em;border-radius:50%;background:linear-gradient(135deg,#9b59b6,#3498db)}' +
      '.acc-list b{opacity:1}' +
      '.acc-box{background:rgba(255,255,255,.07);border-radius:.6em;padding:1em 1.2em;margin-bottom:1.4em;font-size:1.05em}' +
      '.acc-modal__buttons--wide .acc-button{display:block;text-align:center;margin:0 0 .8em;padding:.9em 1em;border-radius:.6em}';

    $('body').append('<style id="acc-style">' + css + '</style>');
  }

  /* ===================== СТАРТ ===================== */

  function migrate() {
    // перенос привязки из старого плагина filmix.js
    if (!getAcc('fx')) {
      var t = S('fxv_token', '');
      if (t) {
        var p = S('fxv_profile', {}) || {};
        saveAcc('fx', {
          token: t, name: p.name || p.login || 'Filmix',
          plan: p.is_pro_plus ? 'PRO+' : (p.is_pro ? 'PRO' : 'Бесплатный'),
          quality: p.is_pro_plus ? 2160 : (p.is_pro ? 1080 : 720),
          until: p.pro_date ? parseDate(p.pro_date) : 0, checked: 0
        });
        var uid = S('fxv_uid', '');
        if (uid) Lampa.Storage.set('acc_uid_fx', uid);
      }
    }
  }

  function start() {
    migrate();
    Lampa.Component.add(COMPONENT, component);
    initTemplates();
    initSettings();
    initButton();

    Lampa.Manifest.plugins = {
      type: 'video',
      version: VERSION,
      name: 'Мои аккаунты',
      description: 'Просмотр через свои аккаунты Filmix, KinoPub, VoKino, GetsTV, SakhTV, Rezka',
      component: COMPONENT,
      onContextMenu: function () { return { name: 'Смотреть через мои аккаунты', description: '' }; },
      onContextLauch: function (movie) { onButton(movie); }
    };

    // раз в сутки тихо проверяем привязки (Filmix и KinoPub умеют отдавать статус подписки)
    setTimeout(function () {
      linkedProviders().forEach(function (p) {
        var a = getAcc(p.id);
        if (a && (!a.checked || Date.now() - a.checked > 24 * 3600 * 1000) && (p.id === 'fx' || p.id === 'kp')) refreshAccount(p, true);
      });
    }, 6000);
  }

  if (window.appready) start();
  else {
    Lampa.Listener.follow('app', function (e) {
      if (e.type === 'ready') start();
    });
  }
})();
