// Usage: osascript -l JavaScript search.js bm|bh "query"
var LIMIT = 40, COPY_TTL = 30, ICON_TTL = 30 * 86400, MISS_TTL = 7 * 86400, PENDING_TTL = 60;
var ENV, CACHE, HOME;

// ---------- macOS helpers ----------
function fm() { return $.NSFileManager.defaultManager; }
function getEnv() { return ObjC.deepUnwrap($.NSProcessInfo.processInfo.environment); }
function exists(p) { return fm().fileExistsAtPath(p); }
function mtime(p) {
  var a = fm().attributesOfItemAtPathError(p, null);
  return a.isNil() ? 0 : a.objectForKey('NSFileModificationDate').timeIntervalSince1970;
}
function listDir(p) {
  var a = fm().contentsOfDirectoryAtPathError(p, null);
  return a.isNil() ? [] : ObjC.deepUnwrap(a);
}
function readText(p) {
  var s = $.NSString.stringWithContentsOfFileEncodingError(p, $.NSUTF8StringEncoding, null);
  return s.isNil() ? null : ObjC.unwrap(s);
}
function readPlist(p) {
  var d = $.NSDictionary.dictionaryWithContentsOfFile(p);
  return d.isNil() ? null : ObjC.deepUnwrap(d);
}
function sh(cmd) {
  var app = Application.currentApplication();
  app.includeStandardAdditions = true;
  return app.doShellScript(cmd, { alteringLineEndings: false });
}
function q(s) { return "'" + String(s).replace(/'/g, "'\\''") + "'"; }
function now() { return Date.now() / 1000; }

// ---------- SQLite ----------
// Browsers lock their databases, so query a private copy (cp -c is an instant APFS clone).
function snapshot(src, name) {
  var dst = CACHE + '/db/' + name;
  var age = now() - mtime(dst + '.stamp');
  var changed = Math.max(mtime(src), mtime(src + '-wal')) > mtime(dst + '.stamp');
  if (exists(dst) && (!changed || age < COPY_TTL)) return dst;
  sh('mkdir -p ' + q(CACHE + '/db') + ' && rm -f ' + q(dst) + ' ' + q(dst + '-wal') + ' ' + q(dst + '-shm') +
     ' && { cp -c ' + q(src) + ' ' + q(dst) + ' 2>/dev/null || cp ' + q(src) + ' ' + q(dst) + '; }' +
     ' && { [ ! -f ' + q(src + '-wal') + ' ] || cp ' + q(src + '-wal') + ' ' + q(dst + '-wal') + '; }' +
     ' && touch ' + q(dst + '.stamp'));
  return dst;
}
function sql(db, query) {
  var out = sh('/usr/bin/sqlite3 -json ' + q(db) + ' ' + q(query));
  return out.trim() ? JSON.parse(out) : [];
}
function where(terms, cols) {
  return terms.map(function (t) {
    var like = "'%" + t.replace(/[\\%_]/g, '\\$&').replace(/'/g, "''") + "%' ESCAPE '\\'";
    return ' AND (' + cols.map(function (c) { return 'IFNULL(' + c + ",'') LIKE " + like; }).join(' OR ') + ')';
  }).join('');
}
function matches(terms, title, url) {
  var hay = (title + ' ' + url).toLowerCase();
  return terms.every(function (t) { return hay.indexOf(t) >= 0; });
}

// ---------- Browsers (each returns {title, url, time, browser}) ----------
function chromeProfiles() {
  var root = HOME + '/Library/Application Support/Google/Chrome';
  return listDir(root).filter(function (d) { return d === 'Default' || /^Profile \d+$/.test(d); })
    .map(function (d) { return { name: d, path: root + '/' + d }; });
}
function firefoxProfiles() {
  var root = HOME + '/Library/Application Support/Firefox/Profiles';
  return listDir(root).map(function (d) { return { name: d, path: root + '/' + d }; })
    .filter(function (p) { return exists(p.path + '/places.sqlite'); });
}

var SOURCES = {
  Safari: {
    bm: function (terms) {
      var file = HOME + '/Library/Safari/Bookmarks.plist';
      var root = readPlist(file);
      if (!root) throw new Error('unreadable');
      var found = [];
      (function walk(n) {
        if (n.Title === 'com.apple.ReadingList') return;
        if (n.URLString) {
          var title = (n.URIDictionary || {}).title || n.URLString;
          if (matches(terms, title, n.URLString)) found.push({ title: title, url: n.URLString, time: 0 });
        }
        (n.Children || []).forEach(walk);
      })(root);
      return found;
    },
    bh: function (terms) {
      var db = snapshot(HOME + '/Library/Safari/History.db', 'safari.db');
      return sql(db,
        'SELECT i.url AS url, v.title AS title, MAX(v.visit_time) + 978307200 AS time ' +
        'FROM history_items i JOIN history_visits v ON v.history_item = i.id WHERE 1' +
        where(terms, ['i.url', 'v.title']) + ' GROUP BY i.id ORDER BY time DESC LIMIT ' + LIMIT);
    }
  },
  Chrome: {
    bm: function (terms) {
      var found = [];
      chromeProfiles().forEach(function (p) {
        var text = readText(p.path + '/Bookmarks');
        if (!text) return;
        var roots = JSON.parse(text).roots;
        var walk = function (n) {
          if (!n || typeof n !== 'object') return;
          if (n.type === 'url' && matches(terms, n.name, n.url)) found.push({ title: n.name, url: n.url, time: 0 });
          (n.children || []).forEach(walk);
        };
        Object.keys(roots).forEach(function (k) { walk(roots[k]); });
      });
      return found;
    },
    bh: function (terms) {
      var rows = [];
      chromeProfiles().forEach(function (p) {
        if (!exists(p.path + '/History')) return;
        var db = snapshot(p.path + '/History', 'chrome-' + p.name.replace(/ /g, '_') + '.db');
        rows = rows.concat(sql(db,
          'SELECT url, title, last_visit_time / 1000000 - 11644473600 AS time FROM urls WHERE hidden = 0' +
          where(terms, ['url', 'title']) + ' ORDER BY last_visit_time DESC LIMIT ' + LIMIT));
      });
      return rows;
    }
  },
  Firefox: {
    bm: function (terms) { return firefox(
      'SELECT p.url AS url, b.title AS title, 0 AS time FROM moz_bookmarks b ' +
      "JOIN moz_places p ON p.id = b.fk WHERE b.type = 1 AND p.url NOT LIKE 'place:%'" +
      where(terms, ['p.url', 'b.title']) + ' LIMIT 200'); },
    bh: function (terms) { return firefox(
      'SELECT url, title, last_visit_date / 1000000 AS time FROM moz_places ' +
      'WHERE last_visit_date IS NOT NULL AND hidden = 0' + where(terms, ['url', 'title']) +
      ' ORDER BY last_visit_date DESC LIMIT ' + LIMIT); }
  }
};
function firefox(query) {
  var rows = [];
  firefoxProfiles().forEach(function (p) {
    rows = rows.concat(sql(snapshot(p.path + '/places.sqlite', 'firefox-' + p.name.replace(/[^\w.-]/g, '_') + '.db'), query));
  });
  return rows;
}
function installed(name) {
  if (name === 'Safari') return true;
  return (name === 'Chrome' ? chromeProfiles() : firefoxProfiles()).length > 0;
}

// ---------- Favicons ----------
function addIcons(items) {
  var want = {}, pending = false;
  items.forEach(function (it) {
    it.icon = { path: 'bookmark.png' };
    var m = /^(https?):\/\/([A-Za-z0-9.-]+(?::\d+)?)/.exec(it.arg);
    if (!m) return;
    var host = m[2].toLowerCase(), base = CACHE + '/icons/' + host.replace(':', '_');
    if (exists(base + '.png')) {
      it.icon.path = base + '.png';
      if (now() - mtime(base + '.png') < ICON_TTL) return;
    }
    if (exists(base + '.miss') && now() - mtime(base + '.miss') < MISS_TTL) return;
    pending = true;
    if (!exists(base + '.pending') || now() - mtime(base + '.pending') > PENDING_TTL) want[host] = m[1];
  });
  var args = Object.keys(want).map(function (h) { return q(want[h] + '://' + h); });
  if (args.length) {
    var dir = CACHE + '/icons';
    sh('mkdir -p ' + q(dir) + ' && touch ' +
       Object.keys(want).map(function (h) { return q(dir + '/' + h.replace(':', '_') + '.pending'); }).join(' '));
    sh('/bin/zsh ./fetch.sh ' + q(dir) + ' ' + args.join(' ') + ' >/dev/null 2>&1 &');
  }
  return pending;
}

// ---------- Main ----------
function run(argv) {
  ENV = getEnv();
  HOME = ENV.HOME;
  CACHE = ENV.alfred_workflow_cache || '/tmp/browser-search';
  var mode = argv[0] === 'bh' ? 'bh' : 'bm';
  var terms = (argv[1] || '').toLowerCase().split(/\s+/).filter(String);
  var enabled = ['Safari', 'Chrome', 'Firefox'].filter(function (n) { return ENV['use_' + n.toLowerCase()] !== '0'; });
  var all = [], problems = [];

  enabled.forEach(function (name) {
    try {
      if (!installed(name)) return;
      SOURCES[name][mode](terms).forEach(function (r) { r.browser = name; all.push(r); });
    } catch (e) {
      problems.push(name === 'Safari'
        ? { title: 'Cannot read Safari data', subtitle: 'Give Alfred Full Disk Access, then try again. Press return to open Settings.',
            arg: 'x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles', icon: { path: 'bookmark.png' } }
        : { title: 'Cannot read ' + name + ' data', subtitle: String(e.message || e), valid: false, icon: { path: 'bookmark.png' } });
    }
  });

  if (mode === 'bh') all.sort(function (a, b) { return b.time - a.time; });
  else if (terms.length) all.sort(function (a, b) {
    function score(r) { return matches(terms, String(r.title || ''), '') ? 0 : 1; }
    return score(a) - score(b);
  });

  var DOT = { Safari: '🔵', Chrome: '🟢', Firefox: '🟠' };
  // Note every browser holding each URL, so a merged result can name them all
  var from = {};
  all.forEach(function (r) {
    var list = from['$' + r.url] || (from['$' + r.url] = []);
    if (list.indexOf(r.browser) < 0) list.push(r.browser);
  });

  var seen = {}, items = [];
  for (var i = 0; i < all.length && items.length < LIMIT; i++) {
    var r = all[i];
    if (!r.url || seen['$' + r.url]) continue;
    seen['$' + r.url] = true;
    var names = enabled.filter(function (n) { return from['$' + r.url].indexOf(n) >= 0; });
    var label = names.map(function (n) { return DOT[n]; }).join('') + ' ' + names.join(', ');
    var when = r.time ? ' · ' + new Date(r.time * 1000).toISOString().slice(0, 10) : '';
    items.push({
      uid: r.url, title: r.title || r.url, subtitle: label + when + ' · ' + r.url,
      arg: r.url, quicklookurl: r.url, text: { copy: r.url, largetype: r.url },
      mods: { alt: { arg: r.url, subtitle: 'Copy URL: ' + r.url } }
    });
  }
  var pending = addIcons(items);
  items = problems.concat(items);
  if (!items.length) items = [{ title: enabled.length ? 'No matches' : 'No browser selected',
    subtitle: enabled.length ? 'Try other words' : 'Turn one on in Configure Workflow', valid: false, icon: { path: 'bookmark.png' } }];
  var out = { skipknowledge: true, items: items };
  if (pending) out.rerun = 0.6;
  return JSON.stringify(out);
}
