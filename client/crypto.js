/*
 * crypto.js - symmetric end-to-end encryption (owned by Member 3).
 *
 * Needs nacl-fast.min.js and nacl-util.min.js loaded BEFORE this file.
 * (We use TweetNaCl, not crypto.subtle, because crypto.subtle is disabled
 *  on plain http://192.168.x.x pages.)
 *
 * Algorithm: XSalsa20-Poly1305 (nacl.secretbox), random 24-byte nonce per message.
 * Key: derived from a shared passphrase that never leaves the browser.
 */
(function () {
  const SALT = "csen503-chat-salt-v1"; // fixed, public salt
  const ROUNDS = 10000;                // repeated hashing slows down passphrase guessing
  let key = null;

  // Passphrase -> 32-byte key (SHA-512 repeated ROUNDS times, first 32 bytes kept)
  function deriveKey(passphrase) {
    let h = nacl.hash(nacl.util.decodeUTF8(SALT + passphrase));
    for (let i = 0; i < ROUNDS; i++) h = nacl.hash(h);
    return h.slice(0, nacl.secretbox.keyLength);
  }

  const ChatCrypto = {
    // Call when the user types the shared passphrase. Empty passphrase = no key.
    setPassphrase(passphrase) {
      key = passphrase ? deriveKey(passphrase) : null;
    },

    isReady() {
      return key !== null;
    },

    // plaintext string -> { body: base64 ciphertext, nonce: base64, enc: true }
    encryptText(plaintext) {
      if (!key) throw new Error("No passphrase set");
      const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
      const box = nacl.secretbox(nacl.util.decodeUTF8(plaintext), nonce, key);
      return {
        body: nacl.util.encodeBase64(box),
        nonce: nacl.util.encodeBase64(nonce),
        enc: true,
      };
    },

    // base64 ciphertext + nonce -> plaintext string, or null if it can't be decrypted
    // (wrong passphrase, tampered message, or garbage input)
    decryptText(body, nonce) {
      if (!key) return null;
      try {
        const opened = nacl.secretbox.open(
          nacl.util.decodeBase64(body),
          nacl.util.decodeBase64(nonce),
          key
        );
        return opened ? nacl.util.encodeUTF8(opened) : null;
      } catch (e) {
        return null;
      }
    },
  };

  window.ChatCrypto = ChatCrypto;
})();