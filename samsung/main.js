(function () {
  var CFG = window.CONFIG || {};
  var W = 1920, H = 1080;
  var bar = document.getElementById('bar');
  var statusEl = document.getElementById('status');
  var lines = [], statusTimer = null, statusPinned = false;
  var demoOn = false, hdmiList = [], connOk = null;
  var ip = CFG.READER_IP || localStorage.getItem('readerIp') || '', S = null, fails = 0, scanning = false;
  var editOn = false, roi = document.getElementById('roi'), R = null, curFs = 42;

  function status(msg) {
    lines.push(msg);
    if (lines.length > 9) lines.shift();
    // fixalva (0 gomb): az egesz naplo; egyebkent csak az utolso sor, a Game Translator felirattal
    statusEl.textContent = statusPinned ? lines.join('\n') : 'Game Translator: ' + msg;
    statusEl.style.display = 'block';
    clearTimeout(statusTimer);
    if (!statusPinned) statusTimer = setTimeout(function () { statusEl.style.display = 'none'; }, 20000);
  }

  function qlog(msg) {   // csak a naplóba (0 gomb), nem ugrik fel a képernyőn
    lines.push(msg);
    if (lines.length > 9) lines.shift();
    if (statusPinned) statusEl.textContent = lines.join('\n');
  }

  function hideBar() { bar.style.display = 'none'; }

  // cx, cy: a takarandó terület közepe; w, h: minimális méret (1920x1080 koordinátában)
  function showBar(text, cx, cy, w, h) {
    w = Math.min(Math.max(w, 300), W);
    var left = Math.round(Math.min(Math.max(0, cx - w / 2), W - w));
    if (S && S.offsetX) left = Math.round(Math.min(Math.max(0, left + S.offsetX), W - w));
    bar.textContent = text;
    bar.style.display = 'flex';
    bar.style.width = Math.round(w) + 'px';
    bar.style.left = left + 'px';
    bar.style.top = Math.round(cy) + 'px';
    bar.style.minHeight = Math.round(h) + 'px';
    var fs = (S && S.fontSize) || parseInt(localStorage.getItem('fs') || '42', 10) || 42;
    if (S) {
      bar.style.color = S.textColor || '#fff';
      var c = S.bgColor || '#000000', a = (S.bgOpacity === undefined ? 0.94 : S.bgOpacity);
      bar.style.background = 'rgba(' + parseInt(c.substr(1, 2), 16) + ',' + parseInt(c.substr(3, 2), 16) + ',' + parseInt(c.substr(5, 2), 16) + ',' + a + ')';
      bar.style.top = Math.round(cy + (S.offsetY || 0)) + 'px';
    }
    bar.style.fontSize = fs + 'px';
    while (bar.offsetHeight > 260 && fs > 22) { fs -= 2; bar.style.fontSize = fs + 'px'; }
  }

  // a hang inditasa/vege utan a HDMI-kepet ujra megjelenitjuk (ha a hang-lejatszas elvinne a kepet)
  var curPick = null, reshowT = [];
  function reshowOnce() {
    try {
      if (!curPick) return;
      // teljes ujravalasztas: forras ujra + megjelenites (a sima show nem eleg, ha a TV leallitotta a bemenetet)
      tizen.tvwindow.setSource(curPick, function () {
        tizen.tvwindow.show(function () { qlog('reshow OK'); }, function (e) { qlog('reshow show hiba: ' + e.name + ' ' + e.message); }, ['0px', '0px', W + 'px', H + 'px'], 'MAIN', 'BEHIND');
      }, function (e) { qlog('reshow setSource hiba: ' + e.name + ' ' + e.message); });
    } catch (e) {}
  }
  function reshowVideo() {
    // tobbszor probaljuk: a TV kesve veheti el a kepet a hang indulasa utan
    for (var i = 0; i < reshowT.length; i++) clearTimeout(reshowT[i]);
    reshowT = [setTimeout(reshowOnce, 0), setTimeout(reshowOnce, 400), setTimeout(reshowOnce, 1200), setTimeout(reshowOnce, 3000)];
  }

  // ---- HDMI kép az appon belül (PiP), a HTML réteg mögött
  function startVideo(preferred) {
    try {
      tizen.systeminfo.getPropertyValue('VIDEOSOURCE', function (vs) {
        try { status('VIDEOSOURCE: ' + JSON.stringify(vs).substring(0, 600)); } catch (x) {}
        hdmiList = (vs.connected || []).filter(function (s) { return String(s.type).toUpperCase() === 'HDMI'; });
        var pick = hdmiList[0], i;
        for (i = 0; i < hdmiList.length; i++) {
          if (preferred && String(hdmiList[i].number) === String(preferred)) pick = hdmiList[i];
        }
        if (!pick && preferred) pick = { type: 'HDMI', number: preferred };   // kényszerített próba
        if (!pick) { status('Nincs csatlakoztatott HDMI forras. Nyomj 1-4 gombot a probalkozashoz.'); return; }
        status('HDMI ' + pick.number + ' beallitasa...');
        tizen.tvwindow.setSource(pick, function () {
          tizen.tvwindow.show(
            function () { curPick = pick; status('Kep OK: HDMI ' + pick.number + ' (1-4 gomb = masik HDMI)'); },
            function (e) { status('show hiba: ' + e.name + ' ' + e.message); },
            ['0px', '0px', W + 'px', H + 'px'], 'MAIN', 'BEHIND');
        }, function (e) { status('setSource hiba: ' + e.name + ' ' + e.message); });
      }, function (e) { status('VIDEOSOURCE hiba: ' + e.name + ' ' + e.message); });
    } catch (e) { status('Tizen API hiba: ' + e); }
  }

  // ---- felolvasas: a telefon hangfajlt keszit (/tts), a TV hangszoroja jatssza le
  var lastAid = null, ttsAudio = null, actx = null, curSrc = null;

  // WAV (16 bites PCM) -> Float32 mintak. A hangot Web Audio-val jatsszuk le, nem <audio> elemmel:
  // a Samsung az <audio> lejatszasnal elveheti a HDMI kepet (fekete kep), a Web Audio nem hasznalja a video-eroforrast.
  function parseWav(buf) {
    var dv = new DataView(buf), n = dv.byteLength;
    if (n < 44 || dv.getUint32(0, false) !== 0x52494646) return null;       // "RIFF"
    var pos = 12, rate = 22050, ch = 1, bits = 16, dpos = -1, dlen = 0;
    while (pos + 8 <= n) {
      var id = dv.getUint32(pos, false), len = dv.getUint32(pos + 4, true);
      if (id === 0x666d7420) { ch = dv.getUint16(pos + 10, true); rate = dv.getUint32(pos + 12, true); bits = dv.getUint16(pos + 22, true); }   // "fmt "
      else if (id === 0x64617461) { dpos = pos + 8; dlen = Math.min(len, n - dpos); break; }                                                  // "data"
      pos += 8 + len + (len & 1);
    }
    if (dpos < 0 || bits !== 16 || ch < 1) return null;
    var frames = Math.floor(dlen / (2 * ch)), out = new Float32Array(frames);
    for (var k = 0; k < frames; k++) out[k] = dv.getInt16(dpos + k * 2 * ch, true) / 32768;   // csak az elso csatorna
    return { rate: rate, data: out };
  }

  function diag(tag) {
    try {
      tizen.tvwindow.getSource(function (s) { qlog(tag + ' forras: ' + JSON.stringify(s)); }, function (e) { qlog(tag + ' getSource hiba: ' + e.name); }, 'MAIN');
    } catch (e) { qlog(tag + ' diag hiba: ' + e); }
    try {
      tizen.tvwindow.getRect(function (r) { qlog(tag + ' rect: ' + JSON.stringify(r)); }, function (e) { qlog(tag + ' getRect hiba: ' + e.name); }, 'px', 'MAIN');
    } catch (e) {}
  }

  function playWebAudio(url, vol) {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return false;
    if (!actx) actx = new Ctx();
    var xhr = new XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.responseType = 'arraybuffer';
    xhr.onload = function () {
      try {
        var w = xhr.status === 200 ? parseWav(xhr.response) : null;
        if (!w) { status('Hang hiba: ervenytelen hangfajl'); return; }
        if (actx.resume) actx.resume();
        var b = actx.createBuffer(1, w.data.length, w.rate);
        if (b.copyToChannel) b.copyToChannel(w.data, 0, 0); else b.getChannelData(0).set(w.data);
        if (curSrc) { try { curSrc.onended = null; curSrc.stop(0); } catch (e) {} }
        var src = actx.createBufferSource(), g = actx.createGain();
        src.buffer = b; g.gain.value = vol;
        src.connect(g); g.connect(actx.destination);
        src.onended = function () { qlog('hang vege'); reshowVideo(); };
        curSrc = src;
        qlog('hang indul (' + w.data.length + ' minta, ' + w.rate + ' Hz)');
        src.start(0);
        setTimeout(function () { diag('hang utan 0.6s'); }, 600);
        setTimeout(function () { diag('hang utan 2s'); }, 2000);
        reshowVideo();
      } catch (e) { status('Hang hiba: ' + e); }
    };
    xhr.onerror = function () { status('Hang hiba: nem erheto el a telefon'); };
    xhr.send();
    return true;
  }

  // A hang be van kapcsolva (config.js: TTS: false = ki). A naplo (0 gomb) a hang elott/utan kiirja a kepet.
  function playTts(s) {
    if (CFG.TTS === false) return;
    if (s.aid === undefined) return;
    if (!s.aid) { lastAid = null; return; }          // felolvasas ki vagy nem TV mod
    if (lastAid === null) { lastAid = s.aid; return; } // csatlakozaskor a regi hangot nem jatsszuk
    if (s.aid === lastAid) return;
    lastAid = s.aid;
    var vol = (s.avol === undefined) ? 1 : Math.min(Math.max(s.avol, 0), 1);
    var url = base() + '/tts?id=' + s.aid + '&t=' + Date.now();
    try {
      if (playWebAudio(url, vol)) return;
      // tartalek: sima <audio> elem
      if (!ttsAudio) {
        ttsAudio = new Audio();
        ttsAudio.onplaying = reshowVideo;
        ttsAudio.onended = reshowVideo;
      }
      ttsAudio.src = url;
      ttsAudio.volume = vol;
      var p = ttsAudio.play();
      if (p && p.catch) p.catch(function (e) {
        if (e && (e.name === 'AbortError' || String(e).indexOf('AbortError') >= 0)) return;
        status('Hang hiba: ' + e);
      });
    } catch (e) { status('Hang hiba: ' + e); }
  }

  // ---- lekérdezés a "szemtől" (telefon / PC)
  function poll() {
    if (!ip || demoOn || scanning) return;
    var x = new XMLHttpRequest();
    x.open('GET', base() + '/state?t=' + Date.now());
    x.timeout = 1500;
    x.onload = function () {
      try {
        var s = JSON.parse(x.responseText);
        fails = 0;
        if (connOk !== true) { connOk = true; status('Kapcsolat OK: ' + ip); loadStyle(); }
        if (demoOn) return;
        playTts(s);
        if (s.text && !s.hide) showBar(s.text, s.cx, s.cy, s.w, s.h); else hideBar();
      } catch (e) { status('Hibas valasz: ' + e); }
    };
    var fail = function () {
      if (connOk !== false) { connOk = false; status('Nincs kapcsolat: ' + ip); }
      if (++fails >= 20 && !CFG.READER_IP) { fails = 0; discover(true); }
    };
    x.onerror = fail; x.ontimeout = fail;
    x.send();
  }

  // ---- gombok
  function toggleDemo() {
    demoOn = !demoOn;
    if (demoOn) showBar('Szállj be az autóba, indulunk! (próba felirat – eltakarja az eredetit)', W / 2, 930, 1100, 90);
    else hideBar();
  }

  function base() { return 'http://' + ip + ':' + (CFG.PORT || 8765); }

  // ---- megjelenes (betumeret, szin, hatter) a telefon beallito oldalarol
  function loadStyle() {
    if (!ip) return;
    var x = new XMLHttpRequest();
    x.open('GET', base() + '/config?t=' + Date.now());
    x.timeout = 2000;
    x.onload = function () { try { S = JSON.parse(x.responseText); } catch (e) {} };
    x.send();
  }

  // a TV sajat IP-jebol az alhalozat (ha a TV engedi), kulonben a telepito altal beirt SUBNET
  function tvSubnet() {
    try {
      var tip = (window.webapis && webapis.network && webapis.network.getIp) ? String(webapis.network.getIp()) : '';
      var mm = /^(\d+\.\d+\.\d+\.)\d+$/.exec(tip);
      if (mm) { localStorage.setItem('subnet', mm[1]); return mm[1]; }
    } catch (e) {}
    return '';
  }

  // ---- automatikus parosítas: vegigkeresi a helyi halozatot a telefon felirat-olvasojaert
  function discover(quiet) {
    if (scanning) return;
    var prefix = CFG.SUBNET || tvSubnet() || localStorage.getItem('subnet') || '192.168.1.';
    scanning = true; connOk = null;
    if (!quiet) status('Telefon keresese: ' + prefix + '1-254 ...');
    var next = 1, found = false, pending = 0;
    function probe(n) {
      var host = prefix + n, x = new XMLHttpRequest();
      pending++;
      x.open('GET', 'http://' + host + ':' + (CFG.PORT || 8765) + '/state?t=' + Date.now());
      x.timeout = 900;
      var done = function () { pending--; pump(); };
      x.onload = function () {
        try {
          var j = JSON.parse(x.responseText);
          if (!found && j && j.seq !== undefined) {
            found = true; ip = host; localStorage.setItem('readerIp', host);
            scanning = false; connOk = null; fails = 0;
            status('Telefon megtalalva: ' + host);
          }
        } catch (e) {}
        done();
      };
      x.onerror = done; x.ontimeout = done;
      try { x.send(); } catch (e) { done(); }
    }
    function pump() {
      if (found) return;
      while (pending < 24 && next <= 254) probe(next++);
      if (pending === 0 && next > 254) {
        scanning = false;
        if (!quiet) status('Nem talaltam a telefont (csendben keresek tovabb).');
        setTimeout(function () { discover(true); }, 10000);
      }
    }
    pump();
  }

  function drawRoi() {
    roi.style.left = Math.round(R.regionLeft * W) + 'px';
    roi.style.top = Math.round(R.regionTop * H) + 'px';
    roi.style.width = Math.round((R.regionRight - R.regionLeft) * W) + 'px';
    roi.style.height = Math.round((R.regionBottom - R.regionTop) * H) + 'px';
  }
  function toggleEdit() {
    if (editOn) { editOn = false; roi.style.display = 'none'; return; }
    if (!ip) { status('Meg nincs parositva a telefon'); return; }
    var x = new XMLHttpRequest();
    x.open('GET', base() + '/config?t=' + Date.now());
    x.onload = function () {
      try { R = JSON.parse(x.responseText); editOn = true; drawRoi(); roi.style.display = 'block';
        status('SZERKESZTES: nyilak=mozgat, 4/6=szelesseg, 2/8=magassag, OK=ment, Vissza=megse'); } catch (e) { status('config hiba'); }
    };
    x.onerror = function () { status('Nincs kapcsolat a telefonnal'); };
    x.send();
  }
  function saveRoi() {
    var q = '/set?regionLeft=' + R.regionLeft.toFixed(3) + '&regionRight=' + R.regionRight.toFixed(3) +
            '&regionTop=' + R.regionTop.toFixed(3) + '&regionBottom=' + R.regionBottom.toFixed(3);
    var x = new XMLHttpRequest(); x.open('GET', base() + q); x.send();
    editOn = false; roi.style.display = 'none'; status('Mentve.');
  }
  function clamp(v, a, b) { return Math.min(Math.max(v, a), b); }
  function editKey(k) {
    var d = 0.01, w = R.regionRight - R.regionLeft, h = R.regionBottom - R.regionTop;
    if (k === 37) { R.regionLeft = clamp(R.regionLeft - d, 0, 1 - w); R.regionRight = R.regionLeft + w; }
    else if (k === 39) { R.regionLeft = clamp(R.regionLeft + d, 0, 1 - w); R.regionRight = R.regionLeft + w; }
    else if (k === 38) { R.regionTop = clamp(R.regionTop - d, 0, 1 - h); R.regionBottom = R.regionTop + h; }
    else if (k === 40) { R.regionTop = clamp(R.regionTop + d, 0, 1 - h); R.regionBottom = R.regionTop + h; }
    else if (k === 54) R.regionRight = clamp(R.regionRight + d, R.regionLeft + 0.05, 1);
    else if (k === 52) R.regionRight = clamp(R.regionRight - d, R.regionLeft + 0.05, 1);
    else if (k === 56) R.regionBottom = clamp(R.regionBottom + d, R.regionTop + 0.03, 1);
    else if (k === 50) R.regionBottom = clamp(R.regionBottom - d, R.regionTop + 0.03, 1);
    else if (k === 13) { saveRoi(); return; }
    else if (k === 10009) { editOn = false; roi.style.display = 'none'; status('Megse.'); return; }
    drawRoi();
  }

  document.addEventListener('keydown', function (e) {
    var k = e.keyCode;
    if (editOn) { editKey(k); return; }
    if (k === 53) { toggleEdit(); return; }                // 5: felirat-keret szerkesztes
    if (k === 38 || k === 40) {                            // fel/le: felirat betumeret
      var f = (S && S.fontSize) || parseInt(localStorage.getItem('fs') || '42', 10) || 42;
      f = clamp(f + (k === 38 ? 2 : -2), 20, 80);
      localStorage.setItem('fs', String(f)); status('Betumeret: ' + f);
      if (S) S.fontSize = f;
      if (ip) { var xf = new XMLHttpRequest(); xf.open('GET', base() + '/set?fontSize=' + f); xf.send(); }
      if (demoOn) { demoOn = false; toggleDemo(); }
      return;
    }
    if (k === 10009) { try { tizen.application.getCurrentApplication().exit(); } catch (x) {} }
    else if (k === 13) toggleDemo();                       // OK: próba felirat be/ki
    else if (k >= 49 && k <= 52) startVideo(k - 48);       // 1-4: HDMI bemenet
    else if (k === 48) {                                   // 0: állapot kijelzés fixen
      statusPinned = !statusPinned;
      if (statusPinned) statusEl.textContent = lines.join('\n');
      statusEl.style.display = statusPinned ? 'block' : 'none';
    }
  });

  try {
    ['0', '1', '2', '3', '4', '5', '6', '8'].forEach(function (n) { tizen.tvinputdevice.registerKey(n); });
  } catch (e) {}

  status('Game Translator indul. OK = proba felirat, 0 = allapot, 5 = keret, fel/le = betumeret, Vissza = kilepes');
  startVideo(null);
  setInterval(poll, CFG.POLL_MS || 250);
  setInterval(loadStyle, 3000);
  if (!ip) discover(); else status('Telefon: ' + ip);
})();
