// IDL-driven Borsh codec for the gpu_perps program. No Anchor, no Buffer: just web3.js + the IDL.
// Works in the browser (window.makeCodec) and in Node (module.exports) so it can be tested
// byte-for-byte against Anchor's own coder.
(function (root) {
  function makeCodec(web3, idl) {
    const { PublicKey, TransactionInstruction } = web3;
    const programId = new PublicKey(idl.address);
    const types = Object.fromEntries((idl.types || []).map((t) => [t.name, t]));
    const te = new TextEncoder();
    const td = new TextDecoder();

    // ---------- writer ----------
    function W() {
      const parts = [];
      const fixed = (n, fn) => {
        const b = new Uint8Array(n);
        fn(new DataView(b.buffer));
        parts.push(b);
      };
      const bigLE = (v, n, signed) => {
        let x = BigInt(v);
        if (signed && x < 0n) x = (1n << BigInt(8 * n)) + x;
        const b = new Uint8Array(n);
        for (let i = 0; i < n; i++) {
          b[i] = Number(x & 0xffn);
          x >>= 8n;
        }
        parts.push(b);
      };
      return {
        u8: (v) => fixed(1, (d) => d.setUint8(0, Number(v))),
        bool: (v) => fixed(1, (d) => d.setUint8(0, v ? 1 : 0)),
        u16: (v) => fixed(2, (d) => d.setUint16(0, Number(v), true)),
        u32: (v) => fixed(4, (d) => d.setUint32(0, Number(v), true)),
        big: bigLE,
        bytes: (b) => parts.push(Uint8Array.from(b)),
        done() {
          const len = parts.reduce((a, p) => a + p.length, 0);
          const out = new Uint8Array(len);
          let o = 0;
          for (const p of parts) {
            out.set(p, o);
            o += p.length;
          }
          return out;
        },
      };
    }

    function writeType(w, type, v) {
      if (typeof type === "string") {
        switch (type) {
          case "u8": return w.u8(v);
          case "i8": return w.u8(v & 0xff);
          case "bool": return w.bool(v);
          case "u16": return w.u16(v);
          case "u32": return w.u32(v);
          case "u64": return w.big(v, 8, false);
          case "i64": return w.big(v, 8, true);
          case "u128": return w.big(v, 16, false);
          case "i128": return w.big(v, 16, true);
          case "pubkey": return w.bytes(new PublicKey(v).toBytes());
          case "string": {
            const b = te.encode(v);
            w.u32(b.length);
            return w.bytes(b);
          }
        }
        throw new Error("unsupported type " + type);
      }
      if (type.array) {
        const [inner, n] = type.array;
        for (let i = 0; i < n; i++) writeType(w, inner, v[i]);
        return;
      }
      if (type.defined) {
        const def = types[type.defined.name];
        if (!def || def.type.kind !== "struct") throw new Error("unsupported defined " + type.defined.name);
        for (const f of def.type.fields) {
          if (!(f.name in v)) throw new Error(`missing field ${type.defined.name}.${f.name}`);
          writeType(w, f.type, v[f.name]);
        }
        return;
      }
      throw new Error("unsupported type " + JSON.stringify(type));
    }

    // ---------- reader ----------
    function R(bytes) {
      const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      let o = 0;
      const big = (n, signed) => {
        let x = 0n;
        for (let i = n - 1; i >= 0; i--) x = (x << 8n) | BigInt(bytes[o + i]);
        o += n;
        if (signed && x >= 1n << BigInt(8 * n - 1)) x -= 1n << BigInt(8 * n);
        return x;
      };
      return {
        skip: (n) => (o += n),
        u8: () => d.getUint8(o++),
        u16: () => ((o += 2), d.getUint16(o - 2, true)),
        u32: () => ((o += 4), d.getUint32(o - 4, true)),
        big,
        bytes: (n) => ((o += n), bytes.slice(o - n, o)),
      };
    }

    function readType(r, type) {
      if (typeof type === "string") {
        switch (type) {
          case "u8": return r.u8();
          case "bool": return r.u8() !== 0;
          case "u16": return r.u16();
          case "u32": return r.u32();
          case "u64": return r.big(8, false);
          case "i64": return r.big(8, true);
          case "u128": return r.big(16, false);
          case "i128": return r.big(16, true);
          case "pubkey": return new PublicKey(r.bytes(32));
          case "string": return td.decode(r.bytes(r.u32()));
        }
        throw new Error("unsupported type " + type);
      }
      if (type.array) {
        const [inner, n] = type.array;
        return Array.from({ length: n }, () => readType(r, inner));
      }
      if (type.defined) {
        const def = types[type.defined.name];
        const out = {};
        for (const f of def.type.fields) out[f.name] = readType(r, f.type);
        return out;
      }
      throw new Error("unsupported type " + JSON.stringify(type));
    }

    // ---------- instructions ----------
    const ixByName = Object.fromEntries(idl.instructions.map((i) => [i.name, i]));

    function encodeIxData(name, args) {
      const ix = ixByName[name];
      if (!ix) throw new Error("unknown instruction " + name);
      const w = W();
      w.bytes(ix.discriminator);
      for (const a of ix.args) {
        if (!(a.name in args)) throw new Error(`missing arg ${name}.${a.name}`);
        writeType(w, a.type, args[a.name]);
      }
      return w.done();
    }

    /** accounts: { snake_case_name: PublicKey }. Fixed program addresses come from the IDL. */
    function ix(name, accounts, args = {}) {
      const def = ixByName[name];
      const keys = def.accounts.map((a) => {
        const pk = accounts[a.name] || (a.address ? new PublicKey(a.address) : null);
        if (!pk) throw new Error(`missing account ${name}.${a.name}`);
        return { pubkey: new PublicKey(pk), isSigner: !!a.signer, isWritable: !!a.writable };
      });
      return new TransactionInstruction({ programId, keys, data: encodeIxData(name, args) });
    }

    // ---------- accounts ----------
    const accByName = Object.fromEntries(idl.accounts.map((a) => [a.name, a]));
    const eqDisc = (data, disc) => disc.every((b, i) => data[i] === b);

    function decodeAccount(name, data) {
      const acc = accByName[name];
      if (!eqDisc(data, acc.discriminator)) throw new Error(`not a ${name} account`);
      const r = R(data);
      r.skip(8);
      return readType(r, { defined: { name } });
    }

    function encodeAccount(name, obj) {
      const w = W();
      w.bytes(accByName[name].discriminator);
      writeType(w, { defined: { name } }, obj);
      return w.done();
    }

    function discriminator(name) {
      return Uint8Array.from(accByName[name].discriminator);
    }

    // ---------- events (Anchor emit! -> "Program data: <base64>") ----------
    const events = idl.events || [];
    function b64ToBytes(s) {
      if (typeof atob === "function") return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
      return Uint8Array.from(Buffer.from(s, "base64"));
    }
    function decodeEventBytes(bytes) {
      const ev = events.find((e) => eqDisc(bytes, e.discriminator));
      if (!ev) return null;
      const r = R(bytes);
      r.skip(8);
      return { name: ev.name, data: readType(r, { defined: { name: ev.name } }) };
    }
    /** Decodes every program event in a transaction's log messages. */
    function decodeEventsFromLogs(logs) {
      const out = [];
      for (const l of logs || []) {
        const m = /^Program data: (.+)$/.exec(l);
        if (!m) continue;
        try {
          const ev = decodeEventBytes(b64ToBytes(m[1]));
          if (ev) out.push(ev);
        } catch {}
      }
      return out;
    }
    function encodeEvent(name, obj) {
      const ev = events.find((e) => e.name === name);
      const w = W();
      w.bytes(ev.discriminator);
      writeType(w, { defined: { name } }, obj);
      return w.done();
    }

    // ---------- errors ----------
    function explainError(e) {
      const s = String((e && (e.message || e)) || "");
      const logs = (e && e.logs) || [];
      const m = s.match(/custom program error: 0x([0-9a-f]+)/i) || logs.join("\n").match(/custom program error: 0x([0-9a-f]+)/i);
      if (m) {
        const code = parseInt(m[1], 16);
        const err = (idl.errors || []).find((x) => x.code === code);
        if (err) return `${err.name}: ${err.msg}`;
        return `program error ${code}`;
      }
      const anchorLog = logs.find((l) => l.includes("Error Message:"));
      return anchorLog ? anchorLog.replace(/^Program log: /, "") : s;
    }

    return { programId, ix, encodeIxData, decodeAccount, encodeAccount, discriminator, explainError, decodeEventsFromLogs, encodeEvent, idl };
  }

  if (typeof module !== "undefined" && module.exports) module.exports = { makeCodec };
  else root.makeCodec = makeCodec;
})(typeof window !== "undefined" ? window : globalThis);
