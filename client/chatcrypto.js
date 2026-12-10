// =====================================================================
//  chatcrypto.js - symmetric encryption for Team Chat
//
//  Defines window.ChatCrypto with the two functions app.js expects:
//    encrypt(plainText, passphrase)       -> { body: "<base64>", nonce: "<base64>" }
//    decrypt(body, nonce, passphrase)     -> plainText   (throws if the passphrase is wrong
//                                                         or the message was changed)
//
//  Design (all written in plain JavaScript, no libraries):
//    key      = PBKDF2-HMAC-SHA256(passphrase, fixed salt, 10000 rounds)
//    enc key  = HMAC(key, "chatcrypto-enc"),  mac key = HMAC(key, "chatcrypto-mac")
//    nonce    = 12 random bytes, new for every message (sent as base64 in "nonce")
//    cipher   = ChaCha20(enc key, nonce)   (stream cipher, RFC 8439)
//    body     = base64( ciphertext + HMAC-SHA256(mac key, nonce + ciphertext) )
//
//  Why not the browser's built-in crypto.subtle? It is switched off on plain
//  http://192.168.x.x pages (only https and localhost are allowed), which is
//  how the demo is run. This file works on every page.
//
//  This is a course-project implementation (checked against the standard test
//  vectors), not an audited library. The server only ever sees "body" and "nonce".
// =====================================================================
(function () {
  "use strict";

  // ---------- SHA-256 ----------
  const PRIMES = [];
  for (let n = 2; PRIMES.length < 64; n++) {
    let isPrime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) { isPrime = false; break; }
    if (isPrime) PRIMES.push(n);
  }
  const frac32 = (x) => Math.floor((x - Math.floor(x)) * 4294967296) >>> 0;
  const K = new Uint32Array(PRIMES.map((p) => frac32(Math.cbrt(p))));
  const H0 = new Uint32Array(PRIMES.slice(0, 8).map((p) => frac32(Math.sqrt(p))));

  function sha256(msg) {
    const h = new Uint32Array(H0);
    const len = msg.length;
    const total = ((len + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(total);
    buf.set(msg);
    buf[len] = 0x80;
    const dv = new DataView(buf.buffer);
    dv.setUint32(total - 8, Math.floor((len * 8) / 4294967296));
    dv.setUint32(total - 4, (len * 8) >>> 0);
    const w = new Uint32Array(64);
    for (let off = 0; off < total; off += 64) {
      for (let i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (let i = 16; i < 64; i++) {
        const a = w[i - 15], b = w[i - 2];
        const s0 = ((a >>> 7) | (a << 25)) ^ ((a >>> 18) | (a << 14)) ^ (a >>> 3);
        const s1 = ((b >>> 17) | (b << 15)) ^ ((b >>> 19) | (b << 13)) ^ (b >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (hh + S1 + ch + K[i] + w[i]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        hh = g; g = f; f = e; e = (d + t1) | 0;
        d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] += a; h[1] += b; h[2] += c; h[3] += d;
      h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
    }
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    for (let i = 0; i < 8; i++) odv.setUint32(i * 4, h[i]);
    return out;
  }

  // ---------- HMAC-SHA256 and PBKDF2 ----------
  function concat(...parts) {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let o = 0;
    parts.forEach((p) => { out.set(p, o); o += p.length; });
    return out;
  }

  function hmac(key, msg) {
    if (key.length > 64) key = sha256(key);
    const ipad = new Uint8Array(64).fill(0x36);
    const opad = new Uint8Array(64).fill(0x5c);
    for (let i = 0; i < key.length; i++) { ipad[i] ^= key[i]; opad[i] ^= key[i]; }
    return sha256(concat(opad, sha256(concat(ipad, msg))));
  }

  // one 32-byte block is all we need
  function pbkdf2(pass, salt, rounds) {
    let u = hmac(pass, concat(salt, new Uint8Array([0, 0, 0, 1])));
    const t = new Uint8Array(u);
    for (let i = 1; i < rounds; i++) {
      u = hmac(pass, u);
      for (let j = 0; j < 32; j++) t[j] ^= u[j];
    }
    return t;
  }

  // ---------- ChaCha20 (RFC 8439) ----------
  function quarter(x, a, b, c, d) {
    x[a] = (x[a] + x[b]) | 0; x[d] ^= x[a]; x[d] = (x[d] << 16) | (x[d] >>> 16);
    x[c] = (x[c] + x[d]) | 0; x[b] ^= x[c]; x[b] = (x[b] << 12) | (x[b] >>> 20);
    x[a] = (x[a] + x[b]) | 0; x[d] ^= x[a]; x[d] = (x[d] << 8) | (x[d] >>> 24);
    x[c] = (x[c] + x[d]) | 0; x[b] ^= x[c]; x[b] = (x[b] << 7) | (x[b] >>> 25);
  }

  function chacha20(key, nonce, data, counter) {
    const kdv = new DataView(key.buffer, key.byteOffset, 32);
    const ndv = new DataView(nonce.buffer, nonce.byteOffset, 12);
    const st = new Uint32Array(16);
    st[0] = 0x61707865; st[1] = 0x3320646e; st[2] = 0x79622d32; st[3] = 0x6b206574;
    for (let i = 0; i < 8; i++) st[4 + i] = kdv.getUint32(i * 4, true);
    st[12] = counter >>> 0;
    for (let i = 0; i < 3; i++) st[13 + i] = ndv.getUint32(i * 4, true);

    const out = new Uint8Array(data.length);
    const x = new Uint32Array(16);
    const block = new Uint8Array(64);
    const bdv = new DataView(block.buffer);
    for (let pos = 0; pos < data.length; pos += 64) {
      x.set(st);
      for (let r = 0; r < 10; r++) {
        quarter(x, 0, 4, 8, 12); quarter(x, 1, 5, 9, 13);
        quarter(x, 2, 6, 10, 14); quarter(x, 3, 7, 11, 15);
        quarter(x, 0, 5, 10, 15); quarter(x, 1, 6, 11, 12);
        quarter(x, 2, 7, 8, 13); quarter(x, 3, 4, 9, 14);
      }
      for (let i = 0; i < 16; i++) bdv.setUint32(i * 4, (x[i] + st[i]) | 0, true);
      const n = Math.min(64, data.length - pos);
      for (let i = 0; i < n; i++) out[pos + i] = data[pos + i] ^ block[i];
      st[12] = (st[12] + 1) >>> 0;
    }
    return out;
  }

  // ---------- helpers ----------
  const utf8 = (s) => new TextEncoder().encode(s);

  function toBase64(bytes) {
    let s = "";
    for (let i = 0; i < bytes.length; i += 0x8000) {
      s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(s);
  }

  function fromBase64(text) {
    const s = atob(text);
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
    return out;
  }

  function randomBytes(n) {
    const b = new Uint8Array(n);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(b);
    } else {
      for (let i = 0; i < n; i++) b[i] = Math.floor(Math.random() * 256);
    }
    return b;
  }

  function sameBytes(a, b) {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  }

  // The key only depends on the passphrase, so it is worked out once and remembered
  const SALT = utf8("teamchat-chatcrypto-v1");
  const ROUNDS = 10000;
  let cached = { pass: null, keys: null };

  function keysFor(passphrase) {
    if (typeof passphrase !== "string" || passphrase === "") throw new Error("Passphrase is empty");
    if (cached.pass !== passphrase) {
      const master = pbkdf2(utf8(passphrase), SALT, ROUNDS);
      cached = {
        pass: passphrase,
        keys: { enc: hmac(master, utf8("chatcrypto-enc")), mac: hmac(master, utf8("chatcrypto-mac")) },
      };
    }
    return cached.keys;
  }

  // ---------- public functions ----------
  function encrypt(plainText, passphrase) {
    const keys = keysFor(passphrase);
    const nonce = randomBytes(12);
    const cipher = chacha20(keys.enc, nonce, utf8(String(plainText)), 1);
    const tag = hmac(keys.mac, concat(nonce, cipher));
    return { body: toBase64(concat(cipher, tag)), nonce: toBase64(nonce) };
  }

  function decrypt(body, nonceText, passphrase) {
    const keys = keysFor(passphrase);
    let raw, nonce;
    try {
      raw = fromBase64(body);
      nonce = fromBase64(nonceText);
    } catch (err) {
      throw new Error("Not valid base64");
    }
    if (nonce.length !== 12 || raw.length < 32) throw new Error("Bad ciphertext");
    const cipher = raw.subarray(0, raw.length - 32);
    const tag = raw.subarray(raw.length - 32);
    if (!sameBytes(tag, hmac(keys.mac, concat(nonce, cipher)))) {
      throw new Error("Wrong passphrase or message was changed");
    }
    return new TextDecoder().decode(chacha20(keys.enc, nonce, cipher, 1));
  }

  const api = { encrypt, decrypt, _internals: { sha256, hmac, pbkdf2, chacha20 } };
  (typeof window !== "undefined" ? window : globalThis).ChatCrypto = api;
})();
