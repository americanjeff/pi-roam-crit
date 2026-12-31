import { CRIT_FRAME_CHANNEL } from "./contract.ts";

/** Relay only Crit API and GET/HEAD file requests; the parent supplies authentication. */
export function bridgeSource(prefix: string): string {
	return `(() => {
  const prefix = ${JSON.stringify(prefix)};
  const channel = ${JSON.stringify(CRIT_FRAME_CHANNEL)};
  const baseURI = typeof document !== "undefined" && document.baseURI ? document.baseURI : location.href;
  const piOrigin = new URL(prefix + "/", baseURI).origin;
  const apiRoot = prefix + "/api";
  const filesRoot = prefix + "/files";
  const credentialApi = (path) => /\\/api\\/(?:auth|share|device)(?:\\/|-|$)/.test(path);
  const allowedHeaders = new Set(["accept", "accept-language", "cache-control", "content-type", "if-modified-since", "if-none-match", "pragma", "range", "x-idempotency-key"]);
  const parse = (value) => {
    const raw = typeof value === "string" ? value : value instanceof URL ? value.toString() : value && typeof value.url === "string" ? value.url : undefined;
    if (raw === undefined) return undefined;
    try { return new URL(raw, baseURI); } catch { return undefined; }
  };
  const apiTarget = (value) => {
    const url = parse(value);
    if (url === undefined || url.origin !== piOrigin || credentialApi(url.pathname)) return undefined;
    if (url.pathname === apiRoot || url.pathname.startsWith(apiRoot + "/")) return url;
    if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
      if (credentialApi(url.pathname)) return undefined;
      const target = new URL(prefix + url.pathname + url.search + url.hash, baseURI);
      return target.pathname === apiRoot || target.pathname.startsWith(apiRoot + "/") ? target : undefined;
    }
    return undefined;
  };
  const fileTarget = (value, method) => {
    if (method !== "GET" && method !== "HEAD") return undefined;
    const url = parse(value);
    if (url === undefined || url.origin !== piOrigin) return undefined;
    if (url.pathname === filesRoot || url.pathname.startsWith(filesRoot + "/")) return url;
    if (url.pathname === "/files" || url.pathname.startsWith("/files/")) {
      const target = new URL(prefix + url.pathname + url.search + url.hash, baseURI);
      return target.pathname === filesRoot || target.pathname.startsWith(filesRoot + "/") ? target : undefined;
    }
    return undefined;
  };
  const relayTarget = (value, method) => apiTarget(value) ?? fileTarget(value, method);
  const rewrite = (value) => {
    const target = apiTarget(value);
    if (target !== undefined) return target.href;
    return typeof value === "string" ? value : value instanceof URL ? value.toString() : value;
  };
  const cleanHeaders = (initial) => {
    const result = new Headers(initial);
    for (const name of [...result.keys()]) if (!allowedHeaders.has(name)) result.delete(name);
    return result;
  };
  const preferenceCookies = new Map();
  if (typeof Document !== "undefined") {
    // Expose only Crit's preference cookies in the opaque frame.
    Object.defineProperty(Document.prototype, "cookie", {
      configurable: true,
      get() { return Array.from(preferenceCookies, ([name, value]) => name + "=" + value).join("; "); },
      set(value) {
        const parts = String(value).split(";").map((part) => part.trim());
        const pair = parts.shift() || "";
        const equal = pair.indexOf("=");
        if (equal < 0) return;
        const name = pair.slice(0, equal).trim();
        if (name !== "crit-settings" && name !== "crit-templates") return;
        if (parts.some((part) => /^max-age=0$/i.test(part))) preferenceCookies.delete(name);
        else preferenceCookies.set(name, pair.slice(equal + 1));
      },
    });
  }
  const memoryStorage = () => {
    const values = new Map();
    return {
      get length() { return values.size; },
      key(index) { return Array.from(values.keys())[index] ?? null; },
      getItem(key) { const name = String(key); return values.has(name) ? values.get(name) : null; },
      setItem(key, value) { values.set(String(key), String(value)); },
      removeItem(key) { values.delete(String(key)); },
      clear() { values.clear(); },
    };
  };
  // Use frame-local storage so ambient Pi storage is never read.
  Object.defineProperty(window, "localStorage", { configurable: true, value: memoryStorage() });
  Object.defineProperty(window, "sessionStorage", { configurable: true, value: memoryStorage() });
  if (typeof HTMLImageElement !== "undefined") {
    const imageSource = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, "src");
    if (imageSource?.get !== undefined && imageSource?.set !== undefined) {
      Object.defineProperty(HTMLImageElement.prototype, "src", {
        configurable: true,
        get() { return imageSource.get.call(this); },
        set(value) {
          const target = fileTarget(value, "GET");
          if (target === undefined) {
            imageSource.set.call(this, value);
            return;
          }
          const image = this;
          const request = {};
          image.relayRequest = request;
          void window.fetch(target.href)
            .then((response) => {
              if (!response.ok) throw new Error("Crit file: HTTP " + response.status);
              return response.blob();
            })
            .then((blob) => {
              if (image.relayRequest !== request) return;
              const url = URL.createObjectURL(blob);
              image.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
              image.addEventListener("error", () => URL.revokeObjectURL(url), { once: true });
              imageSource.set.call(image, url);
            })
            .catch(() => {});
        },
      });
      const setAttribute = HTMLImageElement.prototype.setAttribute;
      HTMLImageElement.prototype.setAttribute = function (name, value) {
        if (name.toLowerCase() === "src") {
          this.src = value;
          return;
        }
        setAttribute.call(this, name, value);
      };
    }
  }
  if (typeof Element !== "undefined") {
    const innerHTML = Object.getOwnPropertyDescriptor(Element.prototype, "innerHTML");
    if (innerHTML?.get !== undefined && innerHTML?.set !== undefined) {
      Object.defineProperty(Element.prototype, "innerHTML", {
        configurable: true,
        get() { return innerHTML.get.call(this); },
        set(value) {
          const element = this;
          const html = String(value);
          const request = {};
          element.relayRequest = request;
          for (const url of element.relayObjectUrls || []) URL.revokeObjectURL(url);
          element.relayObjectUrls = [];
          const replacements = [];
          const transformed = html.replace(/(<img\\b[^>]*?\\bsrc\\s*=\\s*)(["'])(.*?)\\2/gi, (match, start, quote, url) => {
            const target = fileTarget(url, "GET");
            if (target === undefined) return match;
            const id = "__crit_file_" + replacements.length + "__";
            replacements.push({ id, target });
            return start + quote + id + quote;
          });
          if (replacements.length === 0) {
            innerHTML.set.call(element, html);
            return;
          }
          void Promise.all(replacements.map(async ({ target }) => {
            const response = await window.fetch(target.href);
            if (!response.ok) throw new Error("Crit file: HTTP " + response.status);
            return response.blob();
          })).then((blobs) => {
            if (element.relayRequest !== request) return;
            let output = transformed;
            const objectUrls = [];
            for (let i = 0; i < replacements.length; i++) {
              const url = URL.createObjectURL(blobs[i]);
              objectUrls.push(url);
              output = output.split(replacements[i].id).join(url);
            }
            element.relayObjectUrls = objectUrls;
            innerHTML.set.call(element, output);
            for (const url of objectUrls) {
              for (const image of element.querySelectorAll("img")) {
                if (image.src === url) {
                  image.addEventListener("load", () => URL.revokeObjectURL(url), { once: true });
                  image.addEventListener("error", () => URL.revokeObjectURL(url), { once: true });
                }
              }
            }
          }).catch(() => {
            if (element.relayRequest === request) innerHTML.set.call(element, html);
          });
        },
      });
    }
  }
  const pending = new Map();
  let sequence = 0;
  const post = (message) => parent.postMessage({ channel, ...message }, "*");
  const answer = (data) => {
    const entry = pending.get(data.id);
    if (!entry) return;
    if (data.kind === "response") {
      entry.answered = true;
      try {
        const body = data.body === false ? null : entry.stream;
        entry.resolve(new Response(body, { status: data.status, statusText: data.statusText, headers: new Headers(data.headers) }));
        if (data.body === false) {
          entry.controller.close();
          pending.delete(data.id);
        }
      } catch (error) {
        entry.controller.error(error);
        entry.reject(error);
        pending.delete(data.id);
      }
    } else if (data.kind === "chunk") entry.controller.enqueue(new Uint8Array(data.chunk));
    else if (data.kind === "done") {
      entry.controller.close();
      pending.delete(data.id);
    } else if (data.kind === "error") {
      const error = new Error(data.error);
      entry.controller.error(error);
      if (!entry.answered) entry.reject(error);
      pending.delete(data.id);
    }
  };
  window.addEventListener("message", (event) => {
    // Accept replies only from the Pi parent origin, not another sandboxed frame.
    if (event.source !== parent || event.origin !== piOrigin) return;
    const data = event.data;
    if (!data || data.channel !== channel) return;
    answer(data);
  });
  const relay = async (request, target) => {
    const id = String(++sequence);
    const body = request.body === null ? undefined : await request.arrayBuffer();
    let controller;
    const stream = new ReadableStream({
      start(current) { controller = current; },
      cancel() { post({ kind: "cancel", id }); },
    });
    return new Promise((resolve, reject) => {
      const entry = { controller, stream, resolve, reject, answered: false };
      const abort = () => {
        if (!pending.has(id)) return;
        post({ kind: "cancel", id });
        const error = new DOMException("Aborted", "AbortError");
        controller.error(error);
        if (!entry.answered) reject(error);
        pending.delete(id);
      };
      pending.set(id, entry);
      if (request.signal.aborted) abort();
      else request.signal.addEventListener("abort", abort, { once: true });
      post({ kind: "request", id, method: request.method, url: target.href, headers: Object.fromEntries(cleanHeaders(request.headers)), body });
    });
  };
  if (window.fetch) {
    const original = window.fetch.bind(window);
    window.fetch = (input, init) => {
      let request;
      try {
        request = input instanceof Request ? new Request(input, init) : new Request(new URL(String(input), baseURI), init);
      } catch (error) { return Promise.reject(error); }
      const target = relayTarget(new URL(request.url, baseURI), request.method);
      if (target !== undefined) return relay(request, target);
      const safe = new Request(request, { credentials: "omit", headers: cleanHeaders(request.headers) });
      return original(safe);
    };
  }
  const sseEventDelimiter = /\\r?\\n\\r?\\n/;
  const maxSseBufferLength = 1024 * 1024;
  const parseSseBlock = (block) => {
    let type = "message";
    const data = [];
    for (const line of block.split(/\\r?\\n/)) {
      if (line.startsWith("event:")) type = line.slice(6).trim();
      if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
    }
    if (data.length === 0) return undefined;
    return { type, data: data.join("\\n") };
  };
  class CritEventSource {
    constructor(url) {
      this.url = rewrite(url);
      this.withCredentials = false;
      this.listeners = new Map();
      this.closed = false;
      this.readyState = 0;
      this.connect();
    }
    addEventListener(type, listener) {
      const listeners = this.listeners.get(type) || [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }
    removeEventListener(type, listener) {
      this.listeners.set(type, (this.listeners.get(type) || []).filter((item) => item !== listener));
    }
    close() {
      this.closed = true;
      this.readyState = 2;
      if (this.abort) this.abort.abort();
    }
    connect() {
      if (this.closed) return;
      this.readyState = 0;
      this.abort = new AbortController();
      fetch(this.url, { headers: { accept: "text/event-stream" }, signal: this.abort.signal })
        .then(async (response) => {
          if (!response.ok) throw new Error("Crit events: HTTP " + response.status);
          this.readyState = 1;
          if (this.onopen) this.onopen({});
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          const drain = () => {
            for (;;) {
              const delimiter = sseEventDelimiter.exec(buffer);
              if (delimiter === null) return;
              const block = buffer.slice(0, delimiter.index);
              buffer = buffer.slice(delimiter.index + delimiter[0].length);
              const event = parseSseBlock(block);
              if (event === undefined) continue;
              for (const listener of this.listeners.get(event.type) || []) listener(event);
              if (this["on" + event.type]) this["on" + event.type](event);
            }
          };
          const checkBuffer = () => {
            if (buffer.length > maxSseBufferLength) throw new Error("Crit events: event too large");
          };
          for (;;) {
            const next = await reader.read();
            if (next.done) {
              // Flush the decoder; discard an unterminated trailing SSE event.
              buffer += decoder.decode();
              drain();
              checkBuffer();
              break;
            }
            buffer += decoder.decode(next.value, { stream: true });
            drain();
            checkBuffer();
          }
          throw new Error("Crit events closed");
        })
        .catch((error) => {
          if (this.closed) return;
          this.readyState = 2;
          if (this.onerror) this.onerror(error);
          if (!this.reconnecting) {
            this.reconnecting = true;
            setTimeout(() => {
              this.reconnecting = false;
              this.connect();
            }, 1000);
          }
        });
    }
  }
  CritEventSource.CONNECTING = 0;
  CritEventSource.OPEN = 1;
  CritEventSource.CLOSED = 2;
  CritEventSource.prototype.CONNECTING = 0;
  CritEventSource.prototype.OPEN = 1;
  CritEventSource.prototype.CLOSED = 2;
  window.EventSource = CritEventSource;
  if (window.WebSocket) {
    const piTokenProtocol = "pi" + ".token" + ".";
    const Original = window.WebSocket;
    window.WebSocket = new Proxy(Original, {
      construct(target, args) {
        if (args.length > 0) args[0] = rewrite(args[0]);
        if (args.length > 1) {
          const protocols = args[1];
          const list = Array.isArray(protocols) ? protocols : protocols ? [protocols] : [];
          args[1] = list.filter((protocol) => !protocol.startsWith(piTokenProtocol));
        }
        return Reflect.construct(target, args);
      },
    });
  }
  if (window.XMLHttpRequest) {
    const Original = window.XMLHttpRequest;
    class CritXMLHttpRequest extends Original {
      open(method, url, ...rest) {
        const target = relayTarget(url, method.toUpperCase());
        this.relayState = target === undefined ? undefined : {
          method,
          url: target.href,
          headers: new Headers(),
          responseHeaders: new Headers(),
          readyState: 1,
          status: 0,
          statusText: "",
          response: null,
          responseText: "",
          responseURL: "",
        };
        const state = this.relayState;
        if (state !== undefined) {
          for (const name of ["readyState", "status", "statusText", "response", "responseText", "responseURL"])
            Object.defineProperty(this, name, { configurable: true, get: () => state[name] });
          this.getResponseHeader = (name) => state.responseHeaders.get(name);
          this.getAllResponseHeaders = () => {
            const lines = [];
            state.responseHeaders.forEach((value, name) => lines.push(name + ": " + value));
            return lines.length === 0 ? "" : lines.join("\\r\\n") + "\\r\\n";
          };
        }
        const result = super.open(method, rewrite(url), ...rest);
        Object.defineProperty(this, "withCredentials", { configurable: true, value: false, writable: false });
        return result;
      }
      setRequestHeader(name, value) {
        const state = this.relayState;
        if (state !== undefined) {
          if (allowedHeaders.has(name.toLowerCase())) state.headers.append(name, value);
          return;
        }
        if (allowedHeaders.has(name.toLowerCase())) super.setRequestHeader(name, value);
      }
      send(body) {
        const state = this.relayState;
        if (state === undefined) return super.send(body);
        const controller = new AbortController();
        state.controller = controller;
        const emit = (type) => this.dispatchEvent(new Event(type));
        window.fetch(state.url, { method: state.method, headers: state.headers, body, signal: controller.signal })
          .then(async (response) => {
            state.status = response.status;
            state.statusText = response.statusText;
            state.responseURL = response.url;
            state.responseHeaders = response.headers;
            state.readyState = 2;
            emit("readystatechange");
            const buffer = await response.arrayBuffer();
            const text = new TextDecoder().decode(buffer);
            state.responseText = text;
            if (this.responseType === "json") {
              try { state.response = JSON.parse(text); } catch { state.response = null; }
            } else if (this.responseType === "arraybuffer") state.response = buffer;
            else if (this.responseType === "blob") state.response = new Blob([buffer], { type: response.headers.get("content-type") || "" });
            else state.response = text;
            state.readyState = 4;
            emit("readystatechange");
            emit("load");
            emit("loadend");
          })
          .catch(() => {
            if (controller.signal.aborted) return;
            state.readyState = 4;
            emit("readystatechange");
            emit("error");
            emit("loadend");
          });
      }
      abort() {
        if (this.relayState?.controller !== undefined) {
          this.relayState.controller.abort();
          this.relayState.readyState = 4;
          this.dispatchEvent(new Event("abort"));
          this.dispatchEvent(new Event("loadend"));
          return;
        }
        super.abort();
      }
    }
    window.XMLHttpRequest = CritXMLHttpRequest;
  }
  if (navigator.sendBeacon) {
    navigator.sendBeacon = (url, data) => {
      void fetch(rewrite(url), { method: "POST", body: data, headers: cleanHeaders(), credentials: "omit" });
      return true;
    };
  }
})();`;
}
