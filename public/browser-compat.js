'use strict';
(() => {
  // Native SubtleCrypto and the Clipboard API require a secure browser context.
  // The renderer uses SHA-256 for local cache fingerprints even in HTTP sessions.
  if (!crypto.subtle) {
    const constants = new Uint32Array([
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ]);
    const rotateRight = (value, bits) => (value >>> bits) | (value << (32 - bits));

    function sha256(bytes) {
      const state = new Uint32Array([
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
      ]);
      const padded = new Uint8Array(Math.ceil((bytes.byteLength + 9) / 64) * 64);
      padded.set(bytes);
      padded[bytes.byteLength] = 0x80;
      const input = new DataView(padded.buffer);
      input.setUint32(padded.byteLength - 8, Math.floor(bytes.byteLength / 0x20000000));
      input.setUint32(padded.byteLength - 4, bytes.byteLength * 8);
      const words = new Uint32Array(64);
      for (let offset = 0; offset < padded.byteLength; offset += 64) {
        for (let i = 0; i < 16; i++) words[i] = input.getUint32(offset + i * 4);
        for (let i = 16; i < 64; i++) {
          const x = words[i - 15];
          const y = words[i - 2];
          const sigma0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
          const sigma1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
          words[i] = words[i - 16] + sigma0 + words[i - 7] + sigma1;
        }
        let [a, b, c, d, e, f, g, h] = state;
        for (let i = 0; i < 64; i++) {
          const sum1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
          const choose = (e & f) ^ (~e & g);
          const temp1 = (h + sum1 + choose + constants[i] + words[i]) >>> 0;
          const sum0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
          const majority = (a & b) ^ (a & c) ^ (b & c);
          h = g;
          g = f;
          f = e;
          e = (d + temp1) >>> 0;
          d = c;
          c = b;
          b = a;
          a = (temp1 + sum0 + majority) >>> 0;
        }
        state[0] += a;
        state[1] += b;
        state[2] += c;
        state[3] += d;
        state[4] += e;
        state[5] += f;
        state[6] += g;
        state[7] += h;
      }
      const output = new DataView(new ArrayBuffer(32));
      state.forEach((word, i) => output.setUint32(i * 4, word));
      return output.buffer;
    }

    const constants512 = [
      0x428a2f98d728ae22n, 0x7137449123ef65cdn, 0xb5c0fbcfec4d3b2fn, 0xe9b5dba58189dbbcn,
      0x3956c25bf348b538n, 0x59f111f1b605d019n, 0x923f82a4af194f9bn, 0xab1c5ed5da6d8118n,
      0xd807aa98a3030242n, 0x12835b0145706fben, 0x243185be4ee4b28cn, 0x550c7dc3d5ffb4e2n,
      0x72be5d74f27b896fn, 0x80deb1fe3b1696b1n, 0x9bdc06a725c71235n, 0xc19bf174cf692694n,
      0xe49b69c19ef14ad2n, 0xefbe4786384f25e3n, 0x0fc19dc68b8cd5b5n, 0x240ca1cc77ac9c65n,
      0x2de92c6f592b0275n, 0x4a7484aa6ea6e483n, 0x5cb0a9dcbd41fbd4n, 0x76f988da831153b5n,
      0x983e5152ee66dfabn, 0xa831c66d2db43210n, 0xb00327c898fb213fn, 0xbf597fc7beef0ee4n,
      0xc6e00bf33da88fc2n, 0xd5a79147930aa725n, 0x06ca6351e003826fn, 0x142929670a0e6e70n,
      0x27b70a8546d22ffcn, 0x2e1b21385c26c926n, 0x4d2c6dfc5ac42aedn, 0x53380d139d95b3dfn,
      0x650a73548baf63den, 0x766a0abb3c77b2a8n, 0x81c2c92e47edaee6n, 0x92722c851482353bn,
      0xa2bfe8a14cf10364n, 0xa81a664bbc423001n, 0xc24b8b70d0f89791n, 0xc76c51a30654be30n,
      0xd192e819d6ef5218n, 0xd69906245565a910n, 0xf40e35855771202an, 0x106aa07032bbd1b8n,
      0x19a4c116b8d2d0c8n, 0x1e376c085141ab53n, 0x2748774cdf8eeb99n, 0x34b0bcb5e19b48a8n,
      0x391c0cb3c5c95a63n, 0x4ed8aa4ae3418acbn, 0x5b9cca4f7763e373n, 0x682e6ff3d6b2b8a3n,
      0x748f82ee5defb2fcn, 0x78a5636f43172f60n, 0x84c87814a1f0ab72n, 0x8cc702081a6439ecn,
      0x90befffa23631e28n, 0xa4506cebde82bde9n, 0xbef9a3f7b2c67915n, 0xc67178f2e372532bn,
      0xca273eceea26619cn, 0xd186b8c721c0c207n, 0xeada7dd6cde0eb1en, 0xf57d4f7fee6ed178n,
      0x06f067aa72176fban, 0x0a637dc5a2c898a6n, 0x113f9804bef90daen, 0x1b710b35131c471bn,
      0x28db77f523047d84n, 0x32caab7b40c72493n, 0x3c9ebe0a15c9bebcn, 0x431d67c49c100d4cn,
      0x4cc5d4becb3e42b6n, 0x597f299cfc657e2an, 0x5fcb6fab3ad6faecn, 0x6c44198c4a475817n
    ];
    const wordMask = (1n << 64n) - 1n;
    const rotate64 = (word, bits) => (word >> bits) | ((word << (64n - bits)) & wordMask);

    function sha512(bytes, truncate = false) {
      const state = truncate ? [
        0xcbbb9d5dc1059ed8n, 0x629a292a367cd507n, 0x9159015a3070dd17n, 0x152fecd8f70e5939n,
        0x67332667ffc00b31n, 0x8eb44a8768581511n, 0xdb0c2e0d64f98fa7n, 0x47b5481dbefa4fa4n
      ] : [
        0x6a09e667f3bcc908n, 0xbb67ae8584caa73bn, 0x3c6ef372fe94f82bn, 0xa54ff53a5f1d36f1n,
        0x510e527fade682d1n, 0x9b05688c2b3e6c1fn, 0x1f83d9abfb41bd6bn, 0x5be0cd19137e2179n
      ];
      const padded = new Uint8Array(Math.ceil((bytes.byteLength + 17) / 128) * 128);
      padded.set(bytes);
      padded[bytes.byteLength] = 0x80;
      const input = new DataView(padded.buffer);
      input.setBigUint64(padded.byteLength - 8, BigInt(bytes.byteLength) * 8n);
      const words = new Array(80);
      for (let offset = 0; offset < padded.byteLength; offset += 128) {
        for (let i = 0; i < 16; i++) words[i] = input.getBigUint64(offset + i * 8);
        for (let i = 16; i < 80; i++) {
          const x = words[i - 15];
          const y = words[i - 2];
          const sigma0 = rotate64(x, 1n) ^ rotate64(x, 8n) ^ (x >> 7n);
          const sigma1 = rotate64(y, 19n) ^ rotate64(y, 61n) ^ (y >> 6n);
          words[i] = (words[i - 16] + sigma0 + words[i - 7] + sigma1) & wordMask;
        }
        let [a, b, c, d, e, f, g, h] = state;
        for (let i = 0; i < 80; i++) {
          const sum1 = rotate64(e, 14n) ^ rotate64(e, 18n) ^ rotate64(e, 41n);
          const choose = (e & f) ^ (~e & g);
          const temp1 = (h + sum1 + choose + constants512[i] + words[i]) & wordMask;
          const sum0 = rotate64(a, 28n) ^ rotate64(a, 34n) ^ rotate64(a, 39n);
          const majority = (a & b) ^ (a & c) ^ (b & c);
          h = g;
          g = f;
          f = e;
          e = (d + temp1) & wordMask;
          d = c;
          c = b;
          b = a;
          a = (temp1 + sum0 + majority) & wordMask;
        }
        [a, b, c, d, e, f, g, h].forEach((word, i) => { state[i] = (state[i] + word) & wordMask; });
      }
      const length = truncate ? 48 : 64;
      const output = new DataView(new ArrayBuffer(length));
      state.slice(0, length / 8).forEach((word, i) => output.setBigUint64(i * 8, word));
      return output.buffer;
    }

    Object.defineProperty(crypto, 'subtle', { value: {
      async digest(algorithm, data) {
        const name = typeof algorithm === 'string' ? algorithm : algorithm?.name;
        const normalized = name?.toUpperCase();
        let bytes;
        if (data instanceof ArrayBuffer) bytes = new Uint8Array(data);
        else if (ArrayBuffer.isView(data)) bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        else throw new TypeError('Digest input must be a buffer or typed array');
        if (normalized === 'SHA-256') return sha256(bytes);
        if (normalized === 'SHA-512' || normalized === 'SHA-384') return sha512(bytes, normalized === 'SHA-384');
        throw new DOMException('Unsupported digest algorithm', 'NotSupportedError');
      }
    } });
  }

  if (!navigator.mediaDevices) {
    // HTTP addresses cannot access microphones. Keep device-listing UI usable and
    // report the browser permission restriction when recording is requested.
    Object.defineProperty(navigator, 'mediaDevices', { value: Object.assign(new EventTarget(), {
      async enumerateDevices() { return []; },
      async getUserMedia() { throw new DOMException('Microphone access requires a secure browser context', 'NotAllowedError'); }
    }) });
  }

  if (!navigator.clipboard?.writeText) {
    Object.defineProperty(navigator, 'clipboard', { value: {
      async writeText(text) {
        const field = document.createElement('textarea');
        const previous = document.activeElement;
        field.value = String(text);
        field.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none';
        field.setAttribute('readonly', '');
        // Radix dialogs/drawers trap focus inside their role="dialog" subtree.
        // A temporary field appended to <body> would immediately lose focus (and
        // the selection), making execCommand("copy") return true while copying
        // nothing. Keep the field inside the active dialog when there is one.
        const dialog = typeof previous?.closest === 'function'
          ? previous.closest('[role="dialog"], [role="alertdialog"], [aria-modal="true"]')
          : null;
        (dialog || document.body).append(field);
        try {
          field.focus({ preventScroll: true });
          field.select();
          field.setSelectionRange(0, field.value.length);
          if (!document.execCommand('copy')) throw new DOMException('Clipboard access denied', 'NotAllowedError');
        } finally {
          field.remove();
          previous?.focus({ preventScroll: true });
        }
      }
    } });
  }
})();
