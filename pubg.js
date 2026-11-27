"use strict";

// Read-only runtime & architecture explorer for com.tencent.ig (Frida 16/17 compatible).
// Includes active ptrace/anti-debug bypass to prevent self-termination when attached.

(function () {
  const EXPECTED_PACKAGE = "test"; // Замените на "com.tencent.ig" для реальной цели
  if (globalThis.__FRIDMAN_EXPLORE_RAN__) {
    console.log("[EXPLORE] ALREADY_RAN");
    return;
  }
  globalThis.__FRIDMAN_EXPLORE_RAN__ = true;

  function log(tag, obj) {
    try {
      console.log("[EXPLORE] " + tag + " " + JSON.stringify(obj));
    } catch (e) {
      console.log("[EXPLORE] " + tag + " " + String(obj));
    }
  }

  function findLibcExport(sym) {
    try {
      const m = Process.findModuleByName("libc.so");
      if (m && typeof m.findExportByName === "function") {
        const p = m.findExportByName(sym);
        if (p) return p;
      }
    } catch (_) {}
    try {
      if (typeof Module !== "undefined" && typeof Module.findGlobalExportByName === "function") {
        const p = Module.findGlobalExportByName(sym);
        if (p) return p;
      }
    } catch (_) {}
    try {
      if (typeof Module !== "undefined" && typeof Module.findExportByName === "function") {
        const p = Module.findExportByName("libc.so", sym);
        if (p) return p;
      }
    } catch (_) {}
    return null;
  }

  let _fopen = null;
  let _fread = null;
  let _fclose = null;

  function initStdio() {
    if (_fopen) return true;
    const pOpen = findLibcExport("fopen");
    const pRead = findLibcExport("fread");
    const pClose = findLibcExport("fclose");
    if (!pOpen || !pRead || !pClose) return false;
    _fopen = new NativeFunction(pOpen, "pointer", ["pointer", "pointer"]);
    _fread = new NativeFunction(pRead, "size_t", ["pointer", "size_t", "size_t", "pointer"]);
    _fclose = new NativeFunction(pClose, "int", ["pointer"]);
    return true;
  }

  function readProcText(path, maxBytes) {
    maxBytes = maxBytes || 262144;
    if (!initStdio()) return null;
    const pPath = Memory.allocUtf8String(path);
    const pMode = Memory.allocUtf8String("rb");
    const fp = _fopen(pPath, pMode);
    if (fp.isNull()) return null;
    const chunkSize = 8192;
    const buf = Memory.alloc(chunkSize);
    const parts = [];
    let total = 0;
    try {
      while (total < maxBytes) {
        const want = Math.min(chunkSize, maxBytes - total);
        const n = Number(_fread(buf, 1, want, fp));
        if (!n || n <= 0) break;
        const ab = buf.readByteArray(n);
        if (!ab) break;
        const u8 = new Uint8Array(ab);
        let s = "";
        for (let i = 0; i < u8.length; i++) {
          const b = u8[i];
          s += b === 0 ? "\0" : (b < 128 ? String.fromCharCode(b) : "?");
        }
        parts.push(s);
        total += n;
        if (n < want) break;
      }
    } finally {
      _fclose(fp);
    }
    return parts.join("");
  }

  function getCmdline() {
    const raw = readProcText("/proc/self/cmdline", 4096);
    if (!raw) return "";
    return raw.split("\0").filter(Boolean).join(" ").trim();
  }

  function getProcStatusSummary() {
    const raw = readProcText("/proc/self/status", 16384);
    if (!raw) return null;
    const wanted = new Set(["Name", "State", "Pid", "PPid", "TracerPid", "Threads", "VmPeak", "VmSize", "VmRSS", "RssAnon", "RssFile"]);
    const out = {};
    for (const line of raw.split("\n")) {
      const idx = line.indexOf(":");
      if (idx <= 0) continue;
      const k = line.slice(0, idx).trim();
      if (wanted.has(k)) out[k] = line.slice(idx + 1).trim();
    }
    return out;
  }

  function summarizeMaps() {
    const raw = readProcText("/proc/self/maps", 2 * 1024 * 1024);
    if (!raw) return null;
    const apks = new Set();
    const paks = new Set();
    const obbs = new Set();
    const dexOat = new Set();
    const appSos = new Set();
    let lineCount = 0;
    for (const line of raw.split("\n")) {
      if (!line) continue;
      lineCount++;
      const slash = line.indexOf("/");
      if (slash < 0) continue;
      const p = line.slice(slash).trim().replace(/ \(deleted\)$/, "");
      const low = p.toLowerCase();
      if (low.endsWith(".apk") && (p.includes(EXPECTED_PACKAGE) || p.includes("/data/app/"))) apks.add(p);
      else if (low.endsWith(".pak")) paks.add(p);
      else if (low.endsWith(".obb")) obbs.add(p);
      else if ((low.endsWith(".odex") || low.endsWith(".vdex") || low.endsWith(".dex") || low.endsWith(".oat")) && p.includes(EXPECTED_PACKAGE)) dexOat.add(p);
      else if (low.endsWith(".so") && (p.includes(EXPECTED_PACKAGE) || p.startsWith("/data/data/") || p.startsWith("/data/user/"))) appSos.add(p);
    }
    return {
      totalLines: lineCount,
      apks: Array.from(apks).slice(0, 30),
      paks: Array.from(paks).slice(0, 40),
      obbs: Array.from(obbs).slice(0, 20),
      dexOat: Array.from(dexOat).slice(0, 30),
      appSoCountInMaps: appSos.size
    };
  }

  function summarizeModules() {
    const mods = Process.enumerateModules();
    const appMods = [];
    const interestingSys = [];
    const interestRe = /(ue4|unreal|il2cpp|unity|cocos|godot|anogs|gcloud|tprt|intl|msdk|lua|slua|xlua|tolua|wwise|fmod|vulkan|gles|egl|openal|physx|bullet|pandora|tinker|bugly|crash|tpns|apollo|ace|tersafe|shield|turing|shadow|hermes|v8|quickjs|mono|dotnet|art\.so)/i;

    for (const m of mods) {
      const path = m.path || "";
      const isApp = path.startsWith("/data/") && !path.startsWith("/data/local/tmp/");
      const entry = { name: m.name, sizeKB: Math.round(m.size / 1024), path: path };
      if (isApp) {
        appMods.push(entry);
      } else if (interestRe.test(m.name) || interestRe.test(path)) {
        interestingSys.push(entry);
      }
    }

    appMods.sort((a, b) => b.sizeKB - a.sizeKB);
    interestingSys.sort((a, b) => b.sizeKB - a.sizeKB);

    return {
      totalModules: mods.length,
      appModuleCount: appMods.length,
      appModules: appModules,
      interestingSys: interestingSys.slice(0, 40)
    };
  }

  function inspectTopAppExports(appModules) {
    const results = [];
    const top = appModules.slice(0, 12);
    const interestingSymRe = /(ANativeActivity|AndroidMain|JNI_OnLoad|UE4|Unreal|FEngineLoop|GGameThreadId|lua_newstate|luaL_newstate|slua|xlua|Wwise|AK::|FMOD|GCloud|TDataMaster|TGP|Pandora|Bugly|CrashSight|MSDK|INTL|AnoSDK|TssSDK|Apollo|GVoice|Vulkan|vkCreateInstance)/i;

    for (const info of top) {
      const t0 = Date.now();
      try {
        const mod = Process.findModuleByName(info.name);
        if (!mod) continue;
        const exports = mod.enumerateExports();
        const interesting = [];
        const head = [];
        for (let i = 0; i < exports.length; i++) {
          const name = exports[i].name;
          if (head.length < 10) head.push(name);
          if (interesting.length < 25 && interestingSymRe.test(name)) {
            interesting.push(name);
          }
        }
        results.push({
          name: info.name,
          sizeKB: info.sizeKB,
          exportCount: exports.length,
          ms: Date.now() - t0,
          matchedExports: interesting,
          sampleExports: interesting.length > 0 ? head.slice(0, 6) : head
        });
      } catch (e) {
        results.push({ name: info.name, error: String(e).slice(0, 120) });
      }
    }
    return results;
  }

  function inspectJavaIfAvailable() {
    if (typeof Java === "undefined") return { available: false, reason: "no global Java" };
    if (!Java.available) return { available: false, reason: "Java.available=false" };
    let info = { available: true };
    try {
      Java.performNow(function () {
        const AT = Java.use("android.app.ActivityThread");
        const app = AT.currentApplication();
        if (!app) {
          info.app = null;
          return;
        }
        const pkg = String(app.getPackageName());
        info.packageName = pkg;
        info.applicationClass = String(app.getClass().getName());
        try {
          const pm = app.getPackageManager();
          const pInfo = pm.getPackageInfo(pkg, 0);
          info.versionName = String(pInfo.versionName.value);
          try {
            info.versionCode = Number(pInfo.getLongVersionCode());
          } catch (_) {
            info.versionCode = Number(pInfo.versionCode.value);
          }
          const ai = pInfo.applicationInfo.value;
          info.targetSdkVersion = Number(ai.targetSdkVersion.value);
          try { info.minSdkVersion = Number(ai.minSdkVersion.value); } catch (_) {}
          info.nativeLibraryDir = String(ai.nativeLibraryDir.value);
          info.sourceDir = String(ai.sourceDir.value);
          try {
            const splits = ai.splitSourceDirs.value;
            info.splitCount = splits ? splits.length : 0;
          } catch (_) {}
        } catch (e) {
          info.pmError = String(e).slice(0, 120);
        }
        try {
          const thread = AT.currentActivityThread();
          const mActs = thread.mActivities.value;
          const actNames = [];
          const it = mActs.values().iterator();
          while (it.hasNext() && actNames.length < 10) {
            const rec = it.next();
            const act = rec.activity.value;
            if (act) {
              actNames.push({
                className: String(act.getClass().getName()),
                paused: !!rec.paused.value,
                stopped: !!rec.stopped.value
              });
            }
          }
          info.activities = actNames;
        } catch (e) {
          info.actError = String(e).slice(0, 120);
        }
      });
    } catch (e) {
      info.error = String(e).slice(0, 160);
    }
    return info;
  }

  // =====================================================================
  // НОВЫЙ МОДУЛЬ: Обход ptrace и анти-отладки
  // =====================================================================
  function setupAntiDebugBypass() {
    console.log("[BYPASS] Setting up anti-debug bypass...");

    // 1. Обход ptrace (PTRACE_TRACEME и PTRACE_ATTACH)
    const ptracePtr = Module.findExportByName("libc.so", "ptrace");
    if (ptracePtr) {
      Interceptor.attach(ptracePtr, {
        onEnter: function (args) {
          this.request = args[0].toInt32();
        },
        onLeave: function (retval) {
          if (this.request === 0) { // PTRACE_TRACEME
            console.log("[BYPASS] ptrace(PTRACE_TRACEME) intercepted, returning 0");
            retval.replace(0);
          } else if (this.request === 16) { // PTRACE_ATTACH
            console.log("[BYPASS] ptrace(PTRACE_ATTACH) intercepted, returning 0");
            retval.replace(0);
          }
        }
      });
    }

    // 2. Скрытие TracerPid в /proc/self/status и /proc/self/task/*/status
    const openatPtr = Module.findExportByName("libc.so", "openat");
    const readPtr = Module.findExportByName("libc.so", "read");
    const closePtr = Module.findExportByName("libc.so", "close");

    const fdToPath = new Map();

    if (openatPtr) {
      Interceptor.attach(openatPtr, {
        onEnter: function (args) {
          try {
            this.path = args[1].readCString();
          } catch (e) {
            this.path = "";
          }
          this.fd = -1;
        },
        onLeave: function (retval) {
          this.fd = retval.toInt32();
          if (this.fd > 0 && this.path && this.path.includes("/proc/") && this.path.includes("status")) {
            fdToPath.set(this.fd, this.path);
          }
        }
      });
    }

    if (readPtr) {
      Interceptor.attach(readPtr, {
        onEnter: function (args) {
          this.fd = args[0].toInt32();
          this.buf = args[1];
          this.count = args[2].toInt32();
        },
        onLeave: function (retval) {
          const bytesRead = retval.toInt32();
          if (bytesRead > 0 && fdToPath.has(this.fd)) {
            const path = fdToPath.get(this.fd);
            if (path.includes("status")) {
              try {
                const buf = this.buf.readByteArray(bytesRead);
                if (buf) {
                  const str = String.fromCharCode.apply(null, new Uint8Array(buf));
                  if (str.includes("TracerPid:")) {
                    console.log("[BYPASS] Hiding TracerPid in " + path);
                    const fakeStr = str.replace(/TracerPid:\s*\d+/g, "TracerPid:\t0");
                    const fakeBytes = new Uint8Array(fakeStr.length);
                    for (let i = 0; i < fakeStr.length; i++) {
                      fakeBytes[i] = fakeStr.charCodeAt(i);
                    }
                    const writeLen = Math.min(fakeBytes.length, bytesRead);
                    this.buf.writeByteArray(fakeBytes.slice(0, writeLen));
                  }
                }
              } catch (e) {
                // Игнорируем ошибки чтения буфера
              }
            }
          }
        }
      });
    }

    if (closePtr) {
      Interceptor.attach(closePtr, {
        onEnter: function (args) {
          const fd = args[0].toInt32();
          if (fdToPath.has(fd)) {
            fdToPath.delete(fd);
          }
        }
      });
    }

    // 3. Блокировка подключений к известным портам отладки/Frida (27042, 23946, 63000, 5555)
    const connectPtr = Module.findExportByName("libc.so", "connect");
    if (connectPtr) {
      Interceptor.attach(connectPtr, {
        onEnter: function (args) {
          try {
            const family = args[1].readU16();
            if (family === 2) { // AF_INET
              const port = args[1].add(2).readU16();
              const portHost = ((port & 0xFF) << 8) | ((port >> 8) & 0xFF);
              if (portHost === 27042 || portHost === 23946 || portHost === 63000 || portHost === 5555) {
                console.log("[BYPASS] Blocked connection to debug port " + portHost);
                this.blocked = true;
              }
            }
          } catch (e) {
            // Игнорируем ошибки парсинга sockaddr
          }
        },
        onLeave: function (retval) {
          if (this.blocked) {
            retval.replace(-1); // Возвращаем ошибку подключения
          }
        }
      });
    }
    
    console.log("[BYPASS] Anti-debug bypass active.");
  }

  function runExploration() {
    try {
      // Инициализируем обход отладки ПЕРВЫМ, до любых других проверок игры
      setupAntiDebugBypass();

      const cmdline = getCmdline();
      const env = {
        fridaVersion: typeof Frida !== "undefined" ? Frida.version : null,
        runtime: typeof Script !== "undefined" ? Script.runtime : null,
        pid: Process.id,
        arch: Process.arch,
        platform: Process.platform,
        pointerSize: Process.pointerSize,
        pageSize: Process.pageSize,
        cmdline: cmdline,
        hasJavaGlobal: typeof Java !== "undefined",
        javaAvailable: typeof Java !== "undefined" ? !!Java.available : false,
        hasIl2Cpp: typeof Il2Cpp !== "undefined",
        hasFindGlobalExport: typeof Module !== "undefined" && typeof Module.findGlobalExportByName === "function",
        hasFindExport: typeof Module !== "undefined" && typeof Module.findExportByName === "function"
      };
      log("ENV", env);

      if (cmdline && cmdline.indexOf(EXPECTED_PACKAGE) !== 0) {
        log("ABORT_WRONG_TARGET", { expected: EXPECTED_PACKAGE, actual: cmdline });
        return;
      }

      const procStatus = getProcStatusSummary();
      const threads = Process.enumerateThreads();
      log("PROC", { status: procStatus, threadCount: threads.length });

      const modSummary = summarizeModules();
      log("MODULES_HEADER", {
        totalModules: modSummary.totalModules,
        appModuleCount: modSummary.appModuleCount,
        interestingSysCount: modSummary.interestingSys.length
      });

      // Emit app modules in small chunks so no single log line is truncated
      for (let i = 0; i < modSummary.appModules.length; i += 15) {
        log("APP_MODULES_" + i, modSummary.appModules.slice(i, i + 15));
      }
      log("SYS_MODULES", modSummary.interestingSys);

      const mapsSummary = summarizeMaps();
      log("MAPS", mapsSummary);

      const exportInfo = inspectTopAppExports(modSummary.appModules);
      for (let i = 0; i < exportInfo.length; i++) {
        log("EXPORTS_" + i, exportInfo[i]);
      }

      const javaInfo = inspectJavaIfAvailable();
      log("JAVA", javaInfo);

      // Keep small read-only helpers for follow-up inspection commands
      globalThis.__explore = {
        readProcText: readProcText,
        findLibcExport: findLibcExport,
        moduleExports: function (modName, pattern, limit) {
          const m = Process.findModuleByName(modName);
          if (!m) return { error: "module not found: " + modName };
          const re = pattern ? new RegExp(pattern, "i") : null;
          const out = [];
          const exps = m.enumerateExports();
          for (let i = 0; i < exps.length; i++) {
            const n = exps[i].name;
            if (!re || re.test(n)) {
              out.push(n);
              if (out.length >= (limit || 50)) break;
            }
          }
          return { module: modName, totalExports: exps.length, matched: out };
        },
        moduleImports: function (modName, pattern, limit) {
          const m = Process.findModuleByName(modName);
          if (!m) return { error: "module not found: " + modName };
          const re = pattern ? new RegExp(pattern, "i") : null;
          const out = [];
          const imps = m.enumerateImports();
          for (let i = 0; i < imps.length; i++) {
            const item = imps[i];
            const label = (item.module || "") + "!" + item.name;
            if (!re || re.test(label)) {
              out.push(label);
              if (out.length >= (limit || 50)) break;
            }
          }
          return { module: modName, totalImports: imps.length, matched: out };
        }
      };

      log("DONE", { ok: true, pid: Process.id });
    } catch (e) {
      log("FATAL", { message: String(e), stack: e && e.stack ? String(e.stack).slice(0, 400) : "" });
    }
  }

  setImmediate(runExploration);
})();
