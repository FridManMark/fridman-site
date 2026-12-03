/* FridMan — T3 Arena. Existing FPS button preserved; reversible 3D rig visualization below. */
(function () {
    'use strict';
    var TAG = '[FMDIAG] ';
    var KEY = '__fridmanDiagT3';
    if (globalThis[KEY] && globalThis[KEY].installed) {
        console.log(TAG + 'Already installed in this payload; no duplicate created.');
        return;
    }
    var state = globalThis[KEY] = {
        installed: true, ready: false, error: null, hooked: null, ticks: 0,
        meta: null, unity: null, report: null, warnings: [], exp: null, samples: 0,
        disposeRequested: false,
        dispose: function () { this.disposeRequested = true; }
    };
    function log(m) { console.log(TAG + m); }
    function emit(prefix, text, size) {
        var s = String(text), n = size || 1300, total = Math.ceil(s.length / n) || 1, part = 1;
        for (var i = 0; i < s.length; i += n) { log(prefix + ' ' + part + '/' + total + ' ' + s.slice(i, i + n)); part++; }
        if (!s.length) log(prefix + ' 1/1 ');
    }
    function fail(e) { state.error = String(e && e.stack ? e.stack : e); log('ERROR ' + state.error); }

    var lib;
    try { lib = Process.getModuleByName('libil2cpp.so'); }
    catch (e) { log('NO_IL2CPP_LIBRARY ' + String(e)); state.installed = false; return; }

    function exp(name) {
        var a = (typeof lib.getExportByName === 'function') ? lib.getExportByName(name) : Module.findExportByName('libil2cpp.so', name);
        if (!a) throw new Error('missing IL2CPP export: ' + name);
        return a;
    }
    var N = {};
    function need(k, n, r, p) { N[k] = new NativeFunction(exp(n), r, p); }
    function maybe(k, n, r, p) { try { N[k] = new NativeFunction(exp(n), r, p); } catch (e) { N[k] = null; } }
    try {
        need('domainGet', 'il2cpp_domain_get', 'pointer', []);
        need('assemblies', 'il2cpp_domain_get_assemblies', 'pointer', ['pointer', 'pointer']);
        need('asmImage', 'il2cpp_assembly_get_image', 'pointer', ['pointer']);
        need('imageName', 'il2cpp_image_get_name', 'pointer', ['pointer']);
        need('klass', 'il2cpp_class_from_name', 'pointer', ['pointer', 'pointer', 'pointer']);
        need('className', 'il2cpp_class_get_name', 'pointer', ['pointer']);
        need('classNs', 'il2cpp_class_get_namespace', 'pointer', ['pointer']);
        need('classType', 'il2cpp_class_get_type', 'pointer', ['pointer']);
        need('typeObject', 'il2cpp_type_get_object', 'pointer', ['pointer']);
        need('methods', 'il2cpp_class_get_methods', 'pointer', ['pointer', 'pointer']);
        need('methodName', 'il2cpp_method_get_name', 'pointer', ['pointer']);
        need('paramCount', 'il2cpp_method_get_param_count', 'uint', ['pointer']);
        need('invoke', 'il2cpp_runtime_invoke', 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
        need('unbox', 'il2cpp_object_unbox', 'pointer', ['pointer']);
        need('fieldOf', 'il2cpp_class_get_field_from_name', 'pointer', ['pointer', 'pointer']);
        need('fieldGet', 'il2cpp_field_get_value', 'void', ['pointer', 'pointer', 'pointer']);
        need('strLen', 'il2cpp_string_length', 'int', ['pointer']);
        need('strChars', 'il2cpp_string_chars', 'pointer', ['pointer']);
        need('threadCur', 'il2cpp_thread_current', 'pointer', []);
        need('threadAttach', 'il2cpp_thread_attach', 'pointer', ['pointer']);
        need('arrayLength', 'il2cpp_array_length', 'uint', ['pointer']);
        need('objectNew', 'il2cpp_object_new', 'pointer', ['pointer']);
        need('stringNew', 'il2cpp_string_new', 'pointer', ['pointer']);
        maybe('classParent', 'il2cpp_class_get_parent', 'pointer', ['pointer']);
        maybe('imageClassCount', 'il2cpp_image_get_class_count', 'pointer', ['pointer']);
        maybe('imageClass', 'il2cpp_image_get_class', 'pointer', ['pointer', 'pointer']);
    } catch (e) { fail(e); state.installed = false; return; }

    var ZERO = ptr(0), U8 = Memory.allocUtf8String, PS = Process.pointerSize, ARR_DATA = 32;
    function cstr(p) { return (!p || p.isNull()) ? null : p.readUtf8String(); }
    function mstr(p, max) {
        if (!p || p.isNull()) return null;
        var n = N.strLen(p);
        if (n < 0 || n > (max || 512)) return '<bad:' + n + '>';
        return N.strChars(p).readUtf16String(n);
    }
    function arrLen(a) { return (!a || a.isNull()) ? 0 : N.arrayLength(a); }
    function arrAt(a, i) { return a.add(ARR_DATA + i * PS).readPointer(); }
    function vec3(p) { var q = N.unbox(p); return { x: q.readFloat(), y: q.add(4).readFloat(), z: q.add(8).readFloat() }; }
    function f32(v) { return Memory.alloc(4).writeFloat(v); }

    var IMG = null;
    function loadImages() {
        var map = {}, order = [], size = (PS === 8) ? Memory.alloc(8).writeU64(0) : Memory.alloc(4).writeU32(0);
        var arr = N.assemblies(N.domainGet(), size);
        var len = (PS === 8) ? size.readU64().toNumber() : size.readU32();
        if (arr.isNull() || len < 1 || len > 8192) throw new Error('invalid assembly list');
        for (var i = 0; i < len; i++) {
            var im = N.asmImage(arr.add(i * PS).readPointer());
            var nm = cstr(N.imageName(im));
            if (!nm) continue;
            nm = nm.replace(/\.dll$/i, '');
            map[nm] = im; order.push(nm);
        }
        return { map: map, order: order };
    }
    function findImage(n) { if (!IMG) IMG = loadImages(); return IMG.map[n] || null; }
    function findClass(asm, full) {
        var im = findImage(asm);
        if (!im) return null;
        var i = full.lastIndexOf('.');
        var k = N.klass(im, U8(i < 0 ? '' : full.slice(0, i)), U8(i < 0 ? full : full.slice(i + 1)));
        return (k && !k.isNull()) ? k : null;
    }
    function findClassAny(full) {
        if (!IMG) IMG = loadImages();
        for (var i = 0; i < IMG.order.length; i++) {
            var k = findClass(IMG.order[i], full);
            if (k) return k;
        }
        return null;
    }
    function ptrOk(x) { return (x && typeof x.isNull === 'function' && !x.isNull()) ? x : null; }
    var fpsMethodCache = Object.create(null);
    function findMethod(k, name, count) {
        var cacheKey = String(k) + ':' + name + ':' + count;
        if (Object.prototype.hasOwnProperty.call(fpsMethodCache, cacheKey)) return fpsMethodCache[cacheKey];
        // IL2CPP lists only a class's own methods, so inherited getters/setters
        // (e.g. Camera.get_transform from Component) are found by walking upward.
        var c = k, guard = 0;
        while (c && guard++ < 48) {
            var it = Memory.alloc(PS).writePointer(ZERO), m;
            while (!(m = N.methods(c, it)).isNull()) {
                if (cstr(N.methodName(m)) === name && N.paramCount(m) === count) { fpsMethodCache[cacheKey] = m; return m; }
            }
            if (!N.classParent) break;
            c = N.classParent(c);
            if (!c || c.isNull()) break;
        }
        return null;
    }
    function call(m, recv, args, mode) {
        var pp = (args && args.length) ? Memory.alloc(PS * args.length) : ZERO;
        if (args) for (var i = 0; i < args.length; i++) pp.add(i * PS).writePointer(args[i]);
        var err = Memory.alloc(PS).writePointer(ZERO);
        var r = N.invoke(m, recv || ZERO, pp, err);
        if (!err.readPointer().isNull()) throw new Error('managed exception in ' + cstr(N.methodName(m)));
        if (mode === 'int') return N.unbox(r).readS32();
        if (mode === 'bool') return !!N.unbox(r).readU8();
        if (mode === 'float') return N.unbox(r).readFloat();
        if (mode === 'double') return N.unbox(r).readDouble();
        return r.isNull() ? null : r;
    }
    function withThread(fn) {
        var attached = ZERO;
        try { if (N.threadCur().isNull()) attached = N.threadAttach(N.domainGet()); return fn(); }
        finally { if (!attached.isNull()) { try { N.threadDetach ? N.threadDetach(attached) : 0; } catch (e) { } } }
    }


    var CORE = "UnityEngine.CoreModule", FPS_STEPS = [30, 45, 60, 90, 120];
    // ---------------- FPS button UI (local, reversible) ----------------
    var ui = null;
    function typeOf(k) { return N.typeObject(N.classType(k)); }
    function newStr(v) { return N.stringNew(U8(String(v))); }
    function b8(v) { return Memory.alloc(1).writeU8(v ? 1 : 0); }
    function i32(v) { return Memory.alloc(4).writeS32(v); }
    function f32v(v) { return Memory.alloc(4).writeFloat(v); }
    function vec2(x, y) { var p = Memory.alloc(8); p.writeFloat(x); p.add(4).writeFloat(y); return p; }
    function color4(r, g, b, a) { var p = Memory.alloc(16); p.writeFloat(r); p.add(4).writeFloat(g); p.add(8).writeFloat(b); p.add(12).writeFloat(a); return p; }

    function uiClasses() {
        return {
            Canvas: findClassAny('UnityEngine.Canvas'),
            Scaler: findClassAny('UnityEngine.UI.CanvasScaler'),
            Raycaster: findClassAny('UnityEngine.UI.GraphicRaycaster'),
            Image: findClassAny('UnityEngine.UI.Image'),
            Button: findClassAny('UnityEngine.UI.Button'),
            Text: findClassAny('UnityEngine.UI.Text'),
            Rect: findClassAny('UnityEngine.RectTransform'),
            Font: findClassAny('UnityEngine.Font'),
            Resources: findClassAny('UnityEngine.Resources'),
            Quality: findClassAny('UnityEngine.QualitySettings'),
            GO: findClass(CORE, 'UnityEngine.GameObject'),
            Obj: findClass(CORE, 'UnityEngine.Object'),
            Tr: findClassAny('UnityEngine.Transform'),
            App: findClass(CORE, 'UnityEngine.Application')
        };
    }

    function paintUi(fps) {
        if (!ui || !ui.set_text) return;
        var tgt = (ui.target === null || ui.target === undefined) ? '?' : ui.target;
        var meas = (typeof fps === 'number' && isFinite(fps)) ? Math.round(fps) : null;
        var caption = 'FPS ' + tgt + (meas === null ? '' : ' | ' + meas);
        try { call(ui.set_text, ui.text, [newStr(caption)], 'void'); } catch (e) { }
    }

    function cycleFps() {
        if (!ui) return;
        try {
            var getT = findMethod(ui.K.App, 'get_targetFrameRate', 0);
            var setT = findMethod(ui.K.App, 'set_targetFrameRate', 1);
            var cur = getT ? call(getT, null, null, 'int') : -1;
            var i = FPS_STEPS.indexOf(cur);
            var next = FPS_STEPS[(i + 1) % FPS_STEPS.length];
            if (!ui.original) {
                var vGet0 = ui.K.Quality ? findMethod(ui.K.Quality, 'get_vSyncCount', 0) : null;
                var vSync0 = vGet0 ? call(vGet0, null, null, 'int') : 0;
                ui.original = { target: cur, vSync: vSync0 };
                var vSet0 = ui.K.Quality ? findMethod(ui.K.Quality, 'set_vSyncCount', 1) : null;
                if (vSet0 && vSync0 !== 0) call(vSet0, null, [i32(0)], 'void');
            }
            if (setT) call(setT, null, [i32(next)], 'void');
            var rb = getT ? call(getT, null, null, 'int') : null;
            ui.target = next;
            ui.presses = (ui.presses || 0) + 1;
            var vGet = ui.K.Quality ? findMethod(ui.K.Quality, 'get_vSyncCount', 0) : null;
            log('FPS_APPLY requested=' + next + ' readback=' + rb + ' vSync=' + (vGet ? call(vGet, null, null, 'int') : null) + ' presses=' + ui.presses);
            paintUi(ui.measured);
        } catch (e) { log('FPS_APPLY_ERROR ' + String(e)); }
    }

    function installButtonHook() {
        try {
            var pm = findMethod(ui.K.Button, 'Press', 0);
            if (!pm) { log('UI_NO_PRESS_METHOD'); return; }
            var addr = pm.readPointer();
            var r = Process.findRangeByAddress(addr);
            if (!r || r.protection.indexOf('x') < 0) { log('UI_PRESS_NOT_EXECUTABLE'); return; }
            Interceptor.attach(addr, {
                onEnter: function (args) {
                    try {
                        if (ui && args[0] && args[0].equals(ui.button)) cycleFps();
                        else if (state.rigButton && args[0] && args[0].equals(state.rigButton)) {
                            var view = globalThis.__fridmanRigView;
                            if (view) view.requestEnabled(!view.desired);
                        }
                    } catch (e) { log('BUTTON_ERROR ' + String(e)); }
                }
            });
            log('UI_BUTTON_HOOK Button.Press');
        } catch (e) { log('UI_BUTTON_HOOK_ERROR ' + String(e)); }
    }

    function uiTick() {
        try {
            var t = findClass(CORE, 'UnityEngine.Time');
            var fm = findMethod(t, 'get_frameCount', 0);
            var tm = findMethod(t, 'get_realtimeSinceStartupAsDouble', 0);
            if (!fm || !tm) return;
            var fr = call(fm, null, null, 'int');
            var now = call(tm, null, null, 'double');
            if (ui.selfTestAt === undefined) ui.selfTestAt = now + 4;
            if (ui.lastF !== null) {
                var dt = now - ui.lastT;
                if (dt >= 0.5) {
                    var fps = (fr - ui.lastF) / dt;
                    ui.lastF = fr; ui.lastT = now;
                    ui.measured = fps;
                    paintUi(fps);
                }
            } else { ui.lastF = fr; ui.lastT = now; }
            if (!ui.selfTestDone && now >= ui.selfTestAt) {
                var setT = findMethod(ui.K.App, 'set_targetFrameRate', 1);
                var getT = findMethod(ui.K.App, 'get_targetFrameRate', 0);
                if (!ui.selfPhase) {
                    ui.selfCur = getT ? call(getT, null, null, 'int') : null;
                    if (setT) call(setT, null, [i32(120)], 'void');
                    log('FPS_SELFTEST requested=120 readback=' + (getT ? call(getT, null, null, 'int') : null));
                    ui.selfPhase = 1; ui.selfAt = now + 2.2;
                } else if (now >= (ui.selfAt || 0)) {
                    if (setT && ui.selfCur !== null) call(setT, null, [i32(ui.selfCur)], 'void');
                    ui.target = ui.selfCur;
                    log('FPS_SELFTEST_RESTORED original=' + ui.selfCur + ' readback=' + (getT ? call(getT, null, null, 'int') : null));
                    ui.selfTestDone = true;
                    paintUi(ui.measured);
                }
            }
        } catch (e) { }
    }

    function buildUi() {
        if (ui) { log('UI_ALREADY_PRESENT'); return; }
        var K = uiClasses(), missing = [];
        for (var k in K) if (!K[k]) missing.push(k);
        if (missing.length) { log('UI_MISSING ' + JSON.stringify(missing)); return; }
        var ctor = findMethod(K.GO, '.ctor', 1);
        var add = findMethod(K.GO, 'AddComponent', 1);
        var setActive = findMethod(K.GO, 'SetActive', 1);
        var find = findMethod(K.GO, 'Find', 1);
        var destroy = findMethod(K.Obj, 'Destroy', 1);
        var persistent = findMethod(K.Obj, 'DontDestroyOnLoad', 1);
        var getTr = findMethod(K.GO, 'get_transform', 0);
        var setParent = findMethod(K.Tr, 'SetParent', 2);
        function addC(go, klass) { return call(add, go, [typeOf(klass)]); }
        // RectTransform must exist before any layout call: calling RectTransform
        // setters on a plain Transform makes Unity read out-of-bounds and crash.
        function newGo(name) { var go = N.objectNew(K.GO); call(ctor, go, [newStr(name)], 'void'); call(add, go, [typeOf(K.Rect)]); return go; }
        function layout(rect, x, y, w, h) {
            call(findMethod(K.Rect, 'set_anchorMin', 1), rect, [vec2(0, 1)], 'void');
            call(findMethod(K.Rect, 'set_anchorMax', 1), rect, [vec2(0, 1)], 'void');
            call(findMethod(K.Rect, 'set_pivot', 1), rect, [vec2(0, 1)], 'void');
            call(findMethod(K.Rect, 'set_anchoredPosition', 1), rect, [vec2(x, y)], 'void');
            call(findMethod(K.Rect, 'set_sizeDelta', 1), rect, [vec2(w, h)], 'void');
        }
        var old = call(find, null, [newStr('FridMan.FPS.Cap')]);
        if (old) { try { call(destroy, null, [old], 'void'); } catch (e) { } }
        var font = null, fr = findMethod(K.Resources, 'GetBuiltinResource', 2);
        var names = ['LegacyRuntime.ttf', 'Arial.ttf'];
        for (var i = 0; i < names.length && !font; i++) {
            try { var f = call(fr, null, [typeOf(K.Font), newStr(names[i])], 'raw'); if (f && !f.isNull()) font = f; } catch (e) { }
        }
        if (!font) { log('UI_NO_FONT'); return; }
        var root = newGo('FridMan.FPS.Cap');
        call(setActive, root, [b8(false)], 'void');
        var canvas = addC(root, K.Canvas);
        call(findMethod(K.Canvas, 'set_renderMode', 1), canvas, [i32(0)], 'void');
        call(findMethod(K.Canvas, 'set_sortingOrder', 1), canvas, [i32(32760)], 'void');
        var scaler = addC(root, K.Scaler);
        call(findMethod(K.Scaler, 'set_uiScaleMode', 1), scaler, [i32(1)], 'void');
        call(findMethod(K.Scaler, 'set_referenceResolution', 1), scaler, [vec2(1600, 720)], 'void');
        call(findMethod(K.Scaler, 'set_matchWidthOrHeight', 1), scaler, [f32v(0.5)], 'void');
        addC(root, K.Raycaster);
        var btnGo = newGo('FPS 30-120');
        var rect = call(getTr, btnGo);
        call(setParent, rect, [call(getTr, root), b8(false)], 'void');
        layout(rect, 24, -24, 250, 88);
        var img = addC(btnGo, K.Image);
        call(findMethod(K.Image, 'set_color', 1), img, [color4(0.08, 0.11, 0.17, 0.95)], 'void');
        call(findMethod(K.Image, 'set_raycastTarget', 1), img, [b8(true)], 'void');
        var button = addC(btnGo, K.Button);
        var labelGo = newGo('FPS label');
        var lrect = call(getTr, labelGo);
        call(setParent, lrect, [call(getTr, btnGo), b8(false)], 'void');
        layout(lrect, 0, 0, 250, 88);
        var text = addC(labelGo, K.Text);
        call(findMethod(K.Text, 'set_font', 1), text, [font], 'void');
        call(findMethod(K.Text, 'set_fontSize', 1), text, [i32(34)], 'void');
        call(findMethod(K.Text, 'set_alignment', 1), text, [i32(4)], 'void');
        call(findMethod(K.Text, 'set_color', 1), text, [color4(1, 1, 1, 1)], 'void');
        call(findMethod(K.Text, 'set_raycastTarget', 1), text, [b8(false)], 'void');
        var setText = findMethod(K.Text, 'set_text', 1);
        var getT = findMethod(K.App, 'get_targetFrameRate', 0);
        ui = { K: K, root: root, button: button, text: text, set_text: setText,
            target: getT ? call(getT, null, null, 'int') : null,
            presses: 0, measured: null, lastF: null, lastT: null, original: null, selfTestDone: true };
        call(setText, text, [newStr('FPS ' + ui.target)], 'void');
        call(persistent, null, [root], 'void');
        call(setActive, root, [b8(true)], 'void');
        paintUi(null);
        log('UI_CREATED button="FPS 30-120" target=' + ui.target + ' steps=' + JSON.stringify(FPS_STEPS));
        var rigGo = newGo('FridMan.Bones.Toggle');
        var rigRect = call(getTr, rigGo);
        call(setParent, rigRect, [call(getTr, root), b8(false)], 'void');
        layout(rigRect, 24, -126, 250, 88);
        var rigImage = addC(rigGo, K.Image);
        call(findMethod(K.Image, 'set_color', 1), rigImage, [color4(0.03, 0.24, 0.13, 0.96)], 'void');
        call(findMethod(K.Image, 'set_raycastTarget', 1), rigImage, [b8(true)], 'void');
        state.rigButton = addC(rigGo, K.Button);
        var rigLabel = newGo('FridMan.Bones.Label'), rigLabelRect = call(getTr, rigLabel);
        call(setParent, rigLabelRect, [call(getTr, rigGo), b8(false)], 'void');
        layout(rigLabelRect, 0, 0, 250, 88);
        var rigText = addC(rigLabel, K.Text);
        call(findMethod(K.Text, 'set_font', 1), rigText, [font], 'void');
        call(findMethod(K.Text, 'set_fontSize', 1), rigText, [i32(30)], 'void');
        call(findMethod(K.Text, 'set_alignment', 1), rigText, [i32(4)], 'void');
        call(findMethod(K.Text, 'set_color', 1), rigText, [color4(0.7, 1, 0.75, 1)], 'void');
        call(findMethod(K.Text, 'set_raycastTarget', 1), rigText, [b8(false)], 'void');
        state.paintRigButton = function (caption) { call(setText, rigText, [newStr(caption)], 'void'); };
        var currentView = globalThis.__fridmanRigView;
        state.paintRigButton(currentView && currentView.enabled ? 'BONES ON' : 'BONES OFF');
        log('BONES_BUTTON_CREATED x=24 top=126 width=250 height=88');
        installButtonHook();
    }

    function installTick() {
        var cands = [
            ['UnityEngine.UI', 'UnityEngine.EventSystems.EventSystem', 'Update'],
            ['UnityEngine.CoreModule', 'UnityEngine.Time', 'get_deltaTime'],
            ['UnityEngine.CoreModule', 'UnityEngine.Time', 'get_realtimeSinceStartup']
        ];
        for (var i = 0; i < cands.length; i++) {
            var asm = cands[i][0], cn = cands[i][1], mn = cands[i][2];
            try {
                var k = findClass(asm, cn);
                if (!k) { log('HOOK_SKIP absent ' + cn); continue; }
                var m = findMethod(k, mn, 0);
                if (!m) { log('HOOK_SKIP no-method ' + cn + '.' + mn); continue; }
                var addr = m.readPointer();
                if (addr.isNull()) { log('HOOK_SKIP null ' + cn); continue; }
                var range = Process.findRangeByAddress(addr);
                if (!range || range.protection.indexOf('x') < 0) { log('HOOK_SKIP not-exec ' + cn); continue; }
                Interceptor.attach(addr, { onEnter: onTick });
                state.hooked = cn + '.' + mn;
                log('TICK_HOOK ' + state.hooked);
                return true;
            } catch (e) { log('HOOK_SKIP ' + cn + '.' + mn + ' ' + String(e)); }
        }
        return false;
    }
    function onTick() {
        if (state.disposeRequested) return;
        state.ticks++;
        var pollMs = Date.now();
        if (state.ready && pollMs < (state.nextUiPollMs || 0)) return;
        state.nextUiPollMs = pollMs + 200; // Display sampling only; never changes the chosen FPS cap.
        try {
            withThread(function () {
                if (!state.ready) { buildUi(); state.ready = true; log('FPS_CONTROL_READY no automatic cap test'); return; }
                if (ui) uiTick();
            });
        } catch (e) { fail(e); state.disposeRequested = true; }
    }
    try {
        withThread(function () { IMG = loadImages(); });
        if (!installTick()) log('NO_TICK_HOOK');
    } catch (e) { fail(e); state.installed = false; }
})();


/* Native rig tooling: exact runtime signatures, main-thread calls, retained references. */
(function () {
    'use strict';
    if (globalThis.__fridmanRigCore) throw new Error('Rig core already installed');
    var lib = Process.getModuleByName('libil2cpp.so'), Z = ptr(0), P = Process.pointerSize;
    if (P !== 8 || Process.arch !== 'arm64') throw new Error('This verified build requires arm64');
    var U = Memory.allocUtf8String, E = {}, images = [], classes = {}, methods = {}, retained = {};
    function bind(k, name, ret, args) { E[k] = new NativeFunction(lib.getExportByName('il2cpp_' + name), ret, args); }
    bind('domain', 'domain_get', 'pointer', []);
    bind('assemblies', 'domain_get_assemblies', 'pointer', ['pointer', 'pointer']);
    bind('image', 'assembly_get_image', 'pointer', ['pointer']);
    bind('klass', 'class_from_name', 'pointer', ['pointer', 'pointer', 'pointer']);
    bind('parent', 'class_get_parent', 'pointer', ['pointer']);
    bind('classType', 'class_get_type', 'pointer', ['pointer']);
    bind('typeObject', 'type_get_object', 'pointer', ['pointer']);
    bind('methods', 'class_get_methods', 'pointer', ['pointer', 'pointer']);
    bind('methodName', 'method_get_name', 'pointer', ['pointer']);
    bind('paramCount', 'method_get_param_count', 'uint', ['pointer']);
    bind('paramType', 'method_get_param', 'pointer', ['pointer', 'uint']);
    bind('returnType', 'method_get_return_type', 'pointer', ['pointer']);
    bind('typeName', 'type_get_name', 'pointer', ['pointer']);
    bind('generic', 'method_is_generic', 'bool', ['pointer']);
    bind('invoke', 'runtime_invoke', 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
    bind('unbox', 'object_unbox', 'pointer', ['pointer']);
    bind('strNew', 'string_new', 'pointer', ['pointer']);
    bind('strLen', 'string_length', 'int', ['pointer']);
    bind('strChars', 'string_chars', 'pointer', ['pointer']);
    bind('arrayLen', 'array_length', 'ulong', ['pointer']);
    bind('arrayNew', 'array_new', 'pointer', ['pointer', 'ulong']);
    bind('objectNew', 'object_new', 'pointer', ['pointer']);
    bind('gcNew', 'gchandle_new', 'uint', ['pointer', 'bool']);
    bind('gcGet', 'gchandle_get_target', 'pointer', ['uint']);
    bind('gcFree', 'gchandle_free', 'void', ['uint']);
    bind('gcWrite', 'gc_wbarrier_set_field', 'void', ['pointer', 'pointer', 'pointer']);
    bind('flags', 'method_get_flags', 'uint', ['pointer', 'pointer']);
    bind('objectClass', 'object_get_class', 'pointer', ['pointer']);
    bind('className', 'class_get_name', 'pointer', ['pointer']);
    bind('classNs', 'class_get_namespace', 'pointer', ['pointer']);
    bind('fields', 'class_get_fields', 'pointer', ['pointer', 'pointer']);
    bind('fieldName', 'field_get_name', 'pointer', ['pointer']);
    bind('fieldType', 'field_get_type', 'pointer', ['pointer']);
    bind('fieldFlags', 'field_get_flags', 'uint', ['pointer']);
    bind('fieldGet', 'field_get_value', 'void', ['pointer', 'pointer', 'pointer']);
    bind('valueSize', 'class_value_size', 'int', ['pointer', 'pointer']);
    bind('thread', 'thread_current', 'pointer', []);
    bind('attach', 'thread_attach', 'pointer', ['pointer']);
    bind('detach', 'thread_detach', 'void', ['pointer']);
    function ok(p) { return !!p && typeof p.isNull === 'function' && !p.isNull(); }
    function cstr(p) { return ok(p) ? p.readUtf8String() : ''; }
    function klass(full) {
        if (classes[full]) return classes[full];
        var j = full.lastIndexOf('.');
        for (var i = 0; i < images.length; i++) {
            var k = E.klass(images[i], U(full.slice(0, j)), U(full.slice(j + 1)));
            if (ok(k)) { classes[full] = k; return k; }
        }
        throw new Error('Missing class ' + full);
    }
    function method(full, name, params, ret, optional) {
        var key = full + '.' + name + '(' + params.join(',') + ')->' + ret;
        if (methods[key]) return methods[key];
        var k = klass(full), guard = 0;
        while (ok(k) && guard++ < 48) {
            var it = Memory.alloc(P).writePointer(Z), m;
            while (ok(m = E.methods(k, it))) {
                if (cstr(E.methodName(m)) !== name || E.paramCount(m) !== params.length || E.generic(m)) continue;
                if (ret && cstr(E.typeName(E.returnType(m))) !== ret) continue;
                var match = true;
                for (var a = 0; a < params.length; a++) if (cstr(E.typeName(E.paramType(m, a))) !== params[a]) { match = false; break; }
                if (match) { methods[key] = m; return m; }
            }
            k = E.parent(k);
        }
        if (optional) return null;
        throw new Error('Missing exact signature ' + key);
    }
    function invoke(m, self, args, kind) {
        if (!ok(m)) throw new Error('Null MethodInfo');
        var pp = args && args.length ? Memory.alloc(P * args.length) : Z;
        if (args) for (var a = 0; a < args.length; a++) { if (!args[a]) throw new Error('Non-pointer argument'); pp.add(a * P).writePointer(args[a]); }
        var ex = Memory.alloc(P).writePointer(Z), result = E.invoke(m, self || Z, pp, ex);
        if (ok(ex.readPointer())) throw new Error('Managed exception: ' + cstr(E.methodName(m)));
        if (!kind || kind === 'ref' || kind === 'void') return ok(result) ? result : null;
        if (!ok(result)) throw new Error('Null boxed result from ' + cstr(E.methodName(m)));
        var q = E.unbox(result);
        if (kind === 'int') return q.readS32();
        if (kind === 'bool') return !!q.readU8();
        if (kind === 'float') return q.readFloat();
        if (kind === 'double') return q.readDouble();
        if (kind === 'value') return q;
        throw new Error('Unsupported result kind ' + kind);
    }
    function text(p) { if (!ok(p)) return null; var n = E.strLen(p); return n >= 0 && n <= 2048 ? E.strChars(p).readUtf16String(n) : '<invalid-string>'; }
    function string(s) { return E.strNew(U(String(s))); }
    function i32(n) { return Memory.alloc(4).writeS32(n); }
    function f32(n) { return Memory.alloc(4).writeFloat(n); }
    function bool(b) { return Memory.alloc(1).writeU8(b ? 1 : 0); }
    function vector(x, y, z) { var q = Memory.alloc(12); q.writeFloat(x); q.add(4).writeFloat(y); q.add(8).writeFloat(z); return q; }
    function color(r, g, b, a) { var q = Memory.alloc(16); q.writeFloat(r); q.add(4).writeFloat(g); q.add(8).writeFloat(b); q.add(12).writeFloat(a); return q; }
    function arrayLen(a) { return ok(a) ? Number(E.arrayLen(a)) : 0; }
    function arrayAt(a, i) { if (i < 0 || i >= arrayLen(a)) throw new Error('Array index'); return a.add(32 + P * i).readPointer(); }
    function arrayNew(type, n) { var a = E.arrayNew(klass(type), n); if (!ok(a) || arrayLen(a) !== n) throw new Error('Array allocation failed'); return a; }
    function type(full) { var t = E.typeObject(E.classType(klass(full))); if (!ok(t)) throw new Error('Null System.Type ' + full); return t; }
    function hold(p) { if (!ok(p)) throw new Error('Cannot retain null'); var h = E.gcNew(p, 0); if (!h) throw new Error('GC handle allocation failed'); retained[h] = true; return h; }
    function get(h) { return h ? E.gcGet(h) : Z; }
    function free(h) { if (h && retained[h]) { E.gcFree(h); delete retained[h]; } }
    function create(full) { var p = E.objectNew(klass(full)); if (!ok(p)) throw new Error('Cannot allocate ' + full); return p; }
    function log(name, data) { console.log('[FMRIG] ' + name + (data === undefined ? '' : ' ' + JSON.stringify(data))); }
    var ownThread = Z;
    try {
        if (!ok(E.thread())) ownThread = E.attach(E.domain());
        var size = Memory.alloc(P).writeU64(0), a = E.assemblies(E.domain(), size), n = size.readU64().toNumber();
        if (!ok(a) || n < 1 || n > 8192) throw new Error('Bad assembly table');
        for (var j = 0; j < n; j++) images.push(E.image(a.add(j * P).readPointer()));
        var align = Memory.alloc(4);
        if (E.valueSize(klass('UnityEngine.Vector3'), align) !== 12 || E.valueSize(klass('UnityEngine.Bounds'), align) !== 24 || E.valueSize(klass('UnityEngine.Color'), align) !== 16 || E.valueSize(klass('System.Int32'), align) !== 4) throw new Error('Unexpected value-type ABI');
    } finally { if (ok(ownThread)) E.detach(ownThread); }
    var M = method, C = invoke, nativeAliveAddress = null, nativePositionAddress = null, nativePositionMethod = null;
    var aliveM = M('UnityEngine.Object', 'op_Implicit', ['UnityEngine.Object'], 'System.Boolean');
    var nameM = M('UnityEngine.Object', 'get_name', [], 'System.String');
    var idM = M('UnityEngine.Object', 'GetInstanceID', [], 'System.Int32');
    var frameM = M('UnityEngine.Time', 'get_frameCount', [], 'System.Int32');
    var timeM = M('UnityEngine.Time', 'get_realtimeSinceStartupAsDouble', [], 'System.Double');
    var R = globalThis.__fridmanRigCore = {
        method: M, call: C, klass: klass, type: type, ok: ok, text: text, string: string,
        i32: i32, f32: f32, bool: bool, vector: vector, color: color,
        arrayLen: arrayLen, arrayAt: arrayAt, arrayNew: arrayNew, create: create,
        arraySetRef: function (a, i, p) { if (i < 0 || i >= arrayLen(a)) throw new Error('Array index'); E.gcWrite(a, a.add(32 + P * i), p || Z); },
        hold: hold, get: get, free: free, Z: Z, log: log,
        alive: function (p) { return ok(p) && C(aliveM, null, [p], 'bool'); },
        name: function (p) { return text(C(nameM, p)); },
        id: function (p) { return C(idM, p, null, 'int'); },
        signatureCount: function () { return Object.keys(methods).length; },
        hook: null, onFrame: null, busy: false, lastFrame: -1, faults: 0
    };
    // Native GC leases are released on unload; no Unity scene API is called from this finalizer.
    // Scene-side material backups remain available for a future main-thread recovery.
    if (typeof Script !== 'undefined' && typeof Script.bindWeak === 'function') {
        R.gcLeaseBinding = Script.bindWeak(R, function () {
            var attached = Z;
            try {
                if (!ok(E.thread())) attached = E.attach(E.domain());
                Object.keys(retained).forEach(function (h) { free(Number(h)); });
            } catch (_) { /* A terminated target process needs no GC cleanup. */ }
            finally { if (ok(attached)) { try { E.detach(attached); } catch (_) {} } }
        });
    }
    R.describeMaterialFields = function (obj) {
        var k = E.objectClass(obj), output = { className: cstr(E.classNs(k)) + '.' + cstr(E.className(k)), fields: [] }, depth = 0;
        while (ok(k) && depth++ < 12) {
            var it = Memory.alloc(P).writePointer(Z), f, count = 0;
            while (ok(f = E.fields(k, it)) && count++ < 256) {
                if (E.fieldFlags(f) & 0x10) continue;
                var tn = cstr(E.typeName(E.fieldType(f)));
                if (tn !== 'UnityEngine.Material' && tn !== 'UnityEngine.Material[]') continue;
                var v = Memory.alloc(P).writePointer(Z); E.fieldGet(f, obj, v); var p = v.readPointer(), list = [];
                if (tn === 'UnityEngine.Material[]') {
                    for (var i = 0; i < arrayLen(p) && i < 32; i++) { var mat = arrayAt(p, i); list.push(R.alive(mat) ? { id: R.id(mat), name: R.name(mat) } : null); }
                } else list.push(R.alive(p) ? { id: R.id(p), name: R.name(p) } : null);
                output.fields.push({ name: cstr(E.fieldName(f)), type: tn, materials: list });
            }
            k = E.parent(k);
        }
        return output;
    };
    R.enableAliveReader = function (sample) {
        var flags = E.flags(aliveM, Memory.alloc(4).writeU32(0));
        if (!(flags & 0x10)) throw new Error('Expected static Object.op_Implicit');
        var addr = aliveM.readPointer(), range = Process.findRangeByAddress(addr);
        if (!range || range.protection.indexOf('x') < 0) throw new Error('Non-executable Object.op_Implicit');
        var direct = new NativeFunction(addr, 'bool', ['pointer', 'pointer'], { scheduling: 'exclusive' });
        var expected = C(aliveM, null, [sample], 'bool'), actual = !!direct(sample, aliveM), nullResult = !!direct(Z, aliveM);
        if (!expected || actual !== expected || nullResult) throw new Error('Object liveness ABI comparison failed');
        nativeAliveAddress = addr;
        R.alive = function (p) { return ok(p) && !!direct(p, aliveM); };
        log('LIVENESS_ABI_VERIFIED', { managed: expected, direct: actual, nullResult: nullResult, staticMethod: true });
    };
    R.enablePositionReader = function (sample) {
        var getter = M('UnityEngine.Transform', 'get_position', [], 'UnityEngine.Vector3');
        var injected = M('UnityEngine.Transform', 'get_position_Injected', ['UnityEngine.Vector3&'], 'System.Void');
        var flags = E.flags(injected, Memory.alloc(4).writeU32(0));
        if (flags & 0x10) throw new Error('Unexpected static position getter');
        var addr = injected.readPointer(), range = Process.findRangeByAddress(addr);
        if (!range || range.protection.indexOf('x') < 0) throw new Error('Non-executable position getter');
        var read = new NativeFunction(addr, 'void', ['pointer', 'pointer', 'pointer'], { scheduling: 'exclusive' });
        var buffer = Memory.alloc(12);
        function position(tr) {
            read(tr, buffer, injected);
            var p = [buffer.readFloat(), buffer.add(4).readFloat(), buffer.add(8).readFloat()];
            if (!p.every(Number.isFinite)) throw new Error('Invalid bone position');
            return p;
        }
        var q = C(getter, sample, null, 'value'), expected = [q.readFloat(), q.add(4).readFloat(), q.add(8).readFloat()];
        var actual = position(sample);
        if (actual.some(function (v, i) { return Math.abs(v - expected[i]) > 0.0001; })) throw new Error('Position ABI comparison failed');
        R.position = position; nativePositionAddress = addr; nativePositionMethod = injected;
        log('POSITION_ABI_VERIFIED', { managed: expected, injected: actual, instanceMethod: true });
        enablePositionBatch(sample);
    };
    // CModule performs only the same verified position/liveness calls, batched without JS crossings.
    // GC handles are resolved inside the native loop, so no raw managed-object cache is assumed stable.
    var positionBatchSource = "/* Read only: called on Unity's main thread, using the already ABI-verified getters.\n * Each target is resolved from its existing GC lease and checked before reading.\n * No scene, animation, camera, position or gameplay state is written here. */\ntypedef void *(*HandleTarget)(unsigned int handle);\ntypedef unsigned char (*ObjectAlive)(void *object, void *method);\ntypedef void (*PositionRead)(void *transform, float *out, void *method);\n\nint sample_positions(unsigned int *handles, unsigned int count, float *out,\n                     void *position_method, void *alive_method,\n                     void *get_target_fn, void *object_alive_fn, void *read_position_fn) {\n    unsigned int i;\n    HandleTarget get_target = (HandleTarget)get_target_fn;\n    ObjectAlive object_alive = (ObjectAlive)object_alive_fn;\n    PositionRead read_position = (PositionRead)read_position_fn;\n    if (!handles || !out || !count || count > 2048 || !position_method || !alive_method ||\n        !get_target_fn || !object_alive_fn || !read_position_fn) return -1;\n    for (i = 0; i < count; i++) {\n        void *object = get_target(handles[i]);\n        if (!object || !object_alive(object, alive_method)) return (int)i + 1;\n        read_position(object, out + 3 * i, position_method);\n    }\n    return 0;\n}\n";
    var geometryBatchSource = "/* Pure geometry only. Output is caller-owned scratch memory, never a game Transform.\n * Same joint/link octahedra and inverse-matrix convention as rig-geometry.js. */\ntypedef double (*FridManSquareRoot)(double value);\ntypedef char FridManFloatMustBe4[(sizeof(float) == 4) ? 1 : -1];\ntypedef char FridManIntMustBe4[(sizeof(int) == 4) ? 1 : -1];\ntypedef struct {\n    float *vertices;\n    const float *matrix;\n    unsigned int at;\n    double min[3];\n    double max[3];\n} FridManVertexWriter;\n\nstatic int fm_finite(float value) {\n    union { float f; unsigned int u; } bits;\n    bits.f = value;\n    return (bits.u & 0x7f800000U) != 0x7f800000U;\n}\nstatic int fm_vertex(FridManVertexWriter *w, double x, double y, double z) {\n    const float *m = w->matrix;\n    double p[3];\n    unsigned int k;\n    p[0] = m[0]*x + m[4]*y + m[8]*z + m[12];\n    p[1] = m[1]*x + m[5]*y + m[9]*z + m[13];\n    p[2] = m[2]*x + m[6]*y + m[10]*z + m[14];\n    for (k = 0; k < 3; k++) {\n        float value = (float)p[k];\n        if (!fm_finite(value)) return 0;\n        w->vertices[w->at++] = value;\n        if (p[k] < w->min[k]) w->min[k] = p[k];\n        if (p[k] > w->max[k]) w->max[k] = p[k];\n    }\n    return 1;\n}\n\nint build_markers(const float *points, unsigned int count,\n                  const int *edges, unsigned int edge_count,\n                  const float *inverse_matrix, float *vertices,\n                  float *bounds_center_extents, void *sqrt_fn) {\n    const double jr = 0.026, br = 0.016;\n    FridManVertexWriter w;\n    FridManSquareRoot square_root = (FridManSquareRoot)sqrt_fn;\n    unsigned int i, k;\n    if (!points || !count || count > 2048 || edge_count >= count ||\n        (edge_count && !edges) || !inverse_matrix || !vertices || !bounds_center_extents || !sqrt_fn) return -1;\n    for (i = 0; i < count*3; i++) if (!fm_finite(points[i])) return -2;\n    for (i = 0; i < 16; i++) if (!fm_finite(inverse_matrix[i])) return -2;\n    for (i = 0; i < edge_count*2; i++) if (edges[i] < 0 || (unsigned int)edges[i] >= count) return -3;\n    w.vertices = vertices; w.matrix = inverse_matrix; w.at = 0;\n    for (k = 0; k < 3; k++) { w.min[k] = 3.402823466e38; w.max[k] = -3.402823466e38; }\n    for (i = 0; i < count; i++) {\n        const float *p = points + i*3;\n        if (!fm_vertex(&w,p[0],p[1]+jr,p[2]) || !fm_vertex(&w,p[0],p[1]-jr,p[2]) ||\n            !fm_vertex(&w,p[0]+jr,p[1],p[2]) || !fm_vertex(&w,p[0],p[1],p[2]+jr) ||\n            !fm_vertex(&w,p[0]-jr,p[1],p[2]) || !fm_vertex(&w,p[0],p[1],p[2]-jr)) return -4;\n    }\n    for (i = 0; i < edge_count; i++) {\n        const float *a = points + edges[i*2]*3, *b = points + edges[i*2+1]*3;\n        double dx = (double)b[0]-a[0], dy = (double)b[1]-a[1], dz = (double)b[2]-a[2];\n        double length = square_root(dx*dx+dy*dy+dz*dz), ux, uy, uz, ulen, vx, vy, vz, r, mx, my, mz;\n        if (length < 0.0000001) {\n            for (k = 0; k < 6; k++) if (!fm_vertex(&w,a[0],a[1],a[2])) return -4;\n            continue;\n        }\n        dx /= length; dy /= length; dz /= length;\n        if (dy > -0.9 && dy < 0.9) { ux = -dz; uy = 0; uz = dx; }\n        else { ux = 0; uy = dz; uz = -dy; }\n        ulen = square_root(ux*ux+uy*uy+uz*uz); ux /= ulen; uy /= ulen; uz /= ulen;\n        vx = dy*uz-dz*uy; vy = dz*ux-dx*uz; vz = dx*uy-dy*ux;\n        r = br < length*0.18 ? br : length*0.18;\n        mx = ((double)a[0]+b[0])/2; my = ((double)a[1]+b[1])/2; mz = ((double)a[2]+b[2])/2;\n        if (!fm_vertex(&w,a[0],a[1],a[2]) || !fm_vertex(&w,b[0],b[1],b[2]) ||\n            !fm_vertex(&w,mx+ux*r,my+uy*r,mz+uz*r) || !fm_vertex(&w,mx+vx*r,my+vy*r,mz+vz*r) ||\n            !fm_vertex(&w,mx-ux*r,my-uy*r,mz-uz*r) || !fm_vertex(&w,mx-vx*r,my-vy*r,mz-vz*r)) return -4;\n    }\n    if (w.at != (count+edge_count)*18) return -5;\n    for (k = 0; k < 3; k++) {\n        float center = (float)((w.min[k]+w.max[k])/2);\n        float extent = (float)((w.max[k]-w.min[k]+0.02)/2);\n        if (!fm_finite(center) || !fm_finite(extent)) return -4;\n        bounds_center_extents[k] = center; bounds_center_extents[k+3] = extent;\n    }\n    return 0;\n}\n";
    function enablePositionBatch(sample) {
        R.positionReaderMode = 'direct-validated-staggered';
        try {
            if (typeof CModule !== 'function' || !nativeAliveAddress || !nativePositionAddress) throw new Error('CModule or verified getter unavailable');
            var module = new CModule(positionBatchSource + '\n' + geometryBatchSource), gcTargetAddress = lib.getExportByName('il2cpp_gchandle_get_target');
            var run = new NativeFunction(module.sample_positions, 'int', ['pointer', 'uint', 'pointer', 'pointer', 'pointer', 'pointer', 'pointer', 'pointer'], { scheduling: 'exclusive' });
            function make(handles) {
                if (!handles.length || handles.length > 2048) throw new Error('Invalid batch size');
                var table = Memory.alloc(handles.length * 4), out = Memory.alloc(handles.length * 12);
                handles.forEach(function (h, i) { if (!h || !retained[h]) throw new Error('Batch requires live GC lease'); table.add(i * 4).writeU32(h); });
                return { count: handles.length, table: table, out: out };
            }
            function readBatch(batch, points) {
                if (points.length !== batch.count) throw new Error('Batch point count mismatch');
                var result = run(batch.table, batch.count, batch.out, nativePositionMethod, aliveM,
                    gcTargetAddress, nativeAliveAddress, nativePositionAddress);
                if (result < 0 || result > batch.count) throw new Error('Invalid native position batch result');
                if (result > 0) return false; // Native object was destroyed: request a fresh discovery, never dereference it.
                var values = new Float32Array(batch.out.readByteArray(batch.count * 12));
                for (var i = 0; i < batch.count; i++) for (var k = 0; k < 3; k++) {
                    var value = values[i * 3 + k];
                    if (!Number.isFinite(value)) throw new Error('Invalid batched position');
                    points[i][k] = value;
                }
                return true;
            }
            var h = hold(sample), points = [[0, 0, 0]], expected = R.position(sample), test;
            try { test = make([h]); if (!readBatch(test, points)) throw new Error('Batch sample became invalid'); }
            finally { free(h); }
            if (points[0].some(function (v, i) { return Math.abs(v - expected[i]) > 0.0001; })) throw new Error('Native batch ABI comparison failed');
            R.nativePositionModule = module; R.makePositionBatch = make; R.readPositionBatch = readBatch;
            R.positionReaderMode = 'native-gc-handle-batch';
            log('BATCH_POSITION_ABI_VERIFIED', { managedComparedGetter: expected, batch: points[0], gcHandlesResolvedEachRead: true, mainThreadOnly: true });
            enableGeometryBatch(module, readBatch);
        } catch (e) {
            R.makePositionBatch = null; R.readPositionBatch = null;
            log('BATCH_POSITION_UNAVAILABLE', { reason: String(e), fallback: R.positionReaderMode, automaticRetry: false });
        }
    }
    function enableGeometryBatch(module, readPositions) {
        R.geometryBuilderMode = 'js-reference';
        try {
            var G = globalThis.__fridmanRigGeometry;
            if (!G) throw new Error('Reference geometry unavailable');
            var sqrtAddress = Process.getModuleByName('libm.so').getExportByName('sqrt');
            var sqrt = new NativeFunction(sqrtAddress, 'double', ['double'], { scheduling: 'exclusive' });
            if (sqrt(4) !== 2) throw new Error('libm sqrt ABI comparison failed');
            var build = new NativeFunction(module.build_markers, 'int', ['pointer', 'uint', 'pointer', 'uint', 'pointer', 'pointer', 'pointer', 'pointer'], { scheduling: 'exclusive' });
            function make(positionBatch, spec) {
                if (positionBatch.count !== spec.count || spec.vertexCount !== (spec.count + spec.edges.length) * 6) throw new Error('Native geometry topology mismatch');
                var edges = new Int32Array(spec.edges.length * 2);
                spec.edges.forEach(function (edge, i) { edges[i * 2] = edge[0]; edges[i * 2 + 1] = edge[1]; });
                var edgeBuffer = Memory.alloc(Math.max(8, edges.byteLength));
                if (edges.byteLength) edgeBuffer.writeByteArray(edges.buffer);
                return { positions: positionBatch, edges: edgeBuffer, edgeCount: spec.edges.length,
                    matrix: Memory.alloc(64), outVertices: Memory.alloc(spec.vertexCount * 12), outBounds: Memory.alloc(24), vertexCount: spec.vertexCount };
            }
            function buildOnly(batch) {
                var code = build(batch.positions.out, batch.positions.count, batch.edges, batch.edgeCount,
                    batch.matrix, batch.outVertices, batch.outBounds, sqrtAddress);
                if (code !== 0) throw new Error('Native geometry rejected invalid data: ' + code);
            }
            var fixture = [[2, -1, 0], [2, 0, 0], [2, 0, 0]], spec = G.layout([-1, 0, 1]);
            var packed = new Float32Array([2, -1, 0, 2, 0, 0, 2, 0, 0]);
            var positions = { count: 3, out: Memory.alloc(packed.byteLength) }; positions.out.writeByteArray(packed.buffer);
            var test = make(positions, spec), inverse = new Float32Array([0.5,0,0,0, 0,2,0,0, 0,0,-1,0, -1,3,4,1]);
            test.matrix.writeByteArray(inverse.buffer); buildOnly(test);
            var actual = new Float32Array(test.outVertices.readByteArray(spec.vertexCount * 12));
            var bounds = new Float32Array(test.outBounds.readByteArray(24));
            var expected = G.build(spec, fixture, 0.026, 0.016, Array.prototype.slice.call(inverse)), maxVertexDelta = 0, maxBoundsDelta = 0;
            for (var i = 0; i < actual.length; i++) {
                var delta = Math.abs(actual[i] - expected.vertices[i]);
                if (!Number.isFinite(actual[i]) || delta > 0.0001) throw new Error('Native geometry vertex comparison failed');
                maxVertexDelta = Math.max(maxVertexDelta, delta);
            }
            for (var k = 0; k < 6; k++) {
                var target = k < 3 ? expected.center[k] : expected.size[k - 3] / 2;
                var diff = Math.abs(bounds[k] - target);
                if (!Number.isFinite(bounds[k]) || diff > 0.0001) throw new Error('Native geometry Bounds comparison failed');
                maxBoundsDelta = Math.max(maxBoundsDelta, diff);
            }
            R.makeGeometryBatch = make;
            R.readGeometryBatch = function (batch, inverseValue, points) {
                if (!readPositions(batch.positions, points)) return false;
                batch.matrix.writeByteArray(inverseValue.readByteArray(64));
                buildOnly(batch); return true;
            };
            R.geometryBuilderMode = 'native-octahedra';
            log('NATIVE_GEOMETRY_ABI_VERIFIED', { points: 3, links: 2, includesZeroLength: true,
                inverseNonuniformMirrored: true, maxVertexDelta: maxVertexDelta, maxBoundsDelta: maxBoundsDelta, inputTransformsModified: false });
        } catch (e) {
            R.makeGeometryBatch = null; R.readGeometryBatch = null;
            log('NATIVE_GEOMETRY_UNAVAILABLE', { reason: String(e), fallback: R.geometryBuilderMode, automaticRetry: false });
        }
    }
    R.install = function (callback) {
        if (R.hook) throw new Error('Duplicate rig tick hook');
        R.onFrame = callback;
        var m = M('UnityEngine.EventSystems.EventSystem', 'Update', [], 'System.Void'), addr = m.readPointer();
        var range = Process.findRangeByAddress(addr);
        if (!range || range.protection.indexOf('x') < 0) throw new Error('Non-executable update');
        R.hook = Interceptor.attach(addr, { onLeave: function () {
            if (R.busy || !R.onFrame) return;
            R.busy = true;
            try {
                if (!ok(E.thread())) throw new Error('Game tick is not attached to IL2CPP');
                var frame = C(frameM, null, null, 'int');
                if (frame === R.lastFrame) return;
                R.lastFrame = frame;
                R.onFrame(C(timeM, null, null, 'double'), frame);
            } catch (e) {
                R.faults++;
                if (R.faults <= 4) log('TICK_ERROR', { error: String(e.stack || e), faults: R.faults });
                if (R.faults >= 4) { R.onFrame = null; log('STOPPED_AFTER_REPEATED_ERROR'); }
            } finally { R.busy = false; }
        } });
        log('CORE_READY', { exactSignatures: R.signatureCount(), mainThread: 'EventSystem.Update.onLeave', abi: 'arm64/Vector3=12/Bounds=24' });
    };
})();


/* Pure geometry, independent of Unity/Frida. One joint octahedron and one bone octahedron per edge. */
(function (root) {
    'use strict';
    var faces = [0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 2, 1, 3, 2, 1, 4, 3, 1, 5, 4, 1, 2, 5];
    function layout(parents) {
        var edges = [];
        for (var i = 0; i < parents.length; i++) {
            var p = parents[i];
            if (!Number.isInteger(p) || p < -1 || p >= parents.length || p === i) throw new Error('Invalid bone parent');
            if (p >= 0) edges.push([p, i]);
            var seen = {}, at = i;
            while (at >= 0) { if (seen[at]) throw new Error('Cyclic rig'); seen[at] = true; at = parents[at]; }
        }
        var units = parents.length + edges.length, triangles = new Int32Array(units * faces.length);
        for (var u = 0; u < units; u++) for (var f = 0; f < faces.length; f++) triangles[u * faces.length + f] = u * 6 + faces[f];
        if (units * 6 > 65000) throw new Error('Rig exceeds verified 16-bit mesh size');
        return { count: parents.length, edges: edges, vertexCount: units * 6, triangles: triangles };
    }
    function build(spec, points, jointRadius, boneRadius, inverseMatrix, storage) {
        if (points.length !== spec.count) throw new Error('Bone/point count mismatch');
        var jr = jointRadius === undefined ? 0.025 : jointRadius, br = boneRadius === undefined ? 0.014 : boneRadius;
        if (inverseMatrix && (inverseMatrix.length !== 16 || !inverseMatrix.every(Number.isFinite))) throw new Error('Invalid inverse matrix');
        if (!(jr > 0 && br > 0)) throw new Error('Invalid marker radius');
        if (storage && (!storage.vertices || storage.vertices.length !== spec.vertexCount * 3)) throw new Error('Geometry reuse buffer mismatch');
        var out = storage ? storage.vertices : new Float32Array(spec.vertexCount * 3), at = 0, min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
        function vertex(x, y, z) {
            if (inverseMatrix) {
                var m = inverseMatrix, tx = m[0] * x + m[4] * y + m[8] * z + m[12];
                var ty = m[1] * x + m[5] * y + m[9] * z + m[13], tz = m[2] * x + m[6] * y + m[10] * z + m[14];
                x = tx; y = ty; z = tz;
            }
            if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) throw new Error('Non-finite rig geometry');
            out[at++] = x; out[at++] = y; out[at++] = z;
            if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
            if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
            if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
        }
        points.forEach(function (p) {
            if (!p || p.length !== 3) throw new Error('Invalid point');
            vertex(p[0], p[1] + jr, p[2]); vertex(p[0], p[1] - jr, p[2]);
            vertex(p[0] + jr, p[1], p[2]); vertex(p[0], p[1], p[2] + jr);
            vertex(p[0] - jr, p[1], p[2]); vertex(p[0], p[1], p[2] - jr);
        });
        spec.edges.forEach(function (e) {
            var a = points[e[0]], b = points[e[1]], dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
            var len = Math.hypot(dx, dy, dz), ux, uy, uz;
            if (len < 1e-7) { for (var q = 0; q < 6; q++) vertex(a[0], a[1], a[2]); return; }
            dx /= len; dy /= len; dz /= len;
            if (Math.abs(dy) < 0.9) { ux = -dz; uy = 0; uz = dx; }
            else { ux = 0; uy = dz; uz = -dy; }
            var ul = Math.hypot(ux, uy, uz); ux /= ul; uy /= ul; uz /= ul;
            var vx = dy * uz - dz * uy, vy = dz * ux - dx * uz, vz = dx * uy - dy * ux;
            var r = Math.min(br, len * 0.18), mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, mz = (a[2] + b[2]) / 2;
            vertex(a[0], a[1], a[2]); vertex(b[0], b[1], b[2]);
            vertex(mx + ux * r, my + uy * r, mz + uz * r); vertex(mx + vx * r, my + vy * r, mz + vz * r);
            vertex(mx - ux * r, my - uy * r, mz - uz * r); vertex(mx - vx * r, my - vy * r, mz - vz * r);
        });
        if (at !== out.length) throw new Error('Vertex packing mismatch');
        var result = storage || { vertices: out, center: [0, 0, 0], size: [0, 0, 0] };
        for (var axis = 0; axis < 3; axis++) { result.center[axis] = (min[axis] + max[axis]) / 2; result.size[axis] = max[axis] - min[axis] + 0.02; }
        return result;
    }
    var api = { layout: layout, build: build };
    if (typeof module === 'object' && module.exports) module.exports = api;
    else root.__fridmanRigGeometry = api;
})(globalThis);


/* Actual rig visualization: world-space 3D joints/bones, always on top of 3D objects; ghost-skin lifecycle preserved. */
(function () {
    'use strict';
    var R = globalThis.__fridmanRigCore, G = globalThis.__fridmanRigGeometry, M = R.method, C = R.call;
    if (globalThis.__fridmanRigView) throw new Error('Rig view already installed');
    var O = 'UnityEngine.Object', GO = 'UnityEngine.GameObject', T = 'UnityEngine.Transform';
    var REN = 'UnityEngine.Renderer', SMR = 'UnityEngine.SkinnedMeshRenderer', MAT = 'UnityEngine.Material';
    var MR = 'UnityEngine.MeshRenderer', MF = 'UnityEngine.MeshFilter', MESH = 'UnityEngine.Mesh';
    var PREFIX = 'FridMan.RigBones.v1.', BACKUP = PREFIX + 'Backup.', VIEW = PREFIX + 'View.';
    var GHOST = PREFIX + 'Ghost', INK = PREFIX + 'Ink';
    var A = {
        find: M(O, 'FindObjectsOfType', ['System.Type', 'System.Boolean'], 'UnityEngine.Object[]'),
        all: M('UnityEngine.Resources', 'FindObjectsOfTypeAll', ['System.Type'], 'UnityEngine.Object[]'),
        destroy: M(O, 'Destroy', [O], 'System.Void'), setName: M(O, 'set_name', ['System.String'], 'System.Void'),
        hideFlags: M(O, 'set_hideFlags', ['UnityEngine.HideFlags'], 'System.Void'), getHideFlags: M(O, 'get_hideFlags', [], 'UnityEngine.HideFlags'),
        ctorGo: M(GO, '.ctor', ['System.String'], 'System.Void'), add: M(GO, 'AddComponent', ['System.Type'], 'UnityEngine.Component'),
        component: M(GO, 'GetComponent', ['System.Type'], 'UnityEngine.Component'), active: M(GO, 'SetActive', ['System.Boolean'], 'System.Void'),
        getGo: M('UnityEngine.Component', 'get_gameObject', [], GO), getTr: M(GO, 'get_transform', [], T),
        layer: M(GO, 'get_layer', [], 'System.Int32'), setLayer: M(GO, 'set_layer', ['System.Int32'], 'System.Void'),
        parent: M(T, 'get_parent', [], T), parentSet: M(T, 'SetParent', [T, 'System.Boolean'], 'System.Void'),
        childCount: M(T, 'get_childCount', [], 'System.Int32'), child: M(T, 'GetChild', ['System.Int32'], T),
        root: M(SMR, 'get_rootBone', [], T), bones: M(SMR, 'get_bones', [], T + '[]'),
        getMats: M(REN, 'get_sharedMaterials', [], MAT + '[]'), setMats: M(REN, 'set_sharedMaterials', [MAT + '[]'], 'System.Void'),
        setMat: M(REN, 'set_sharedMaterial', [MAT], 'System.Void'), getMat: M(REN, 'get_sharedMaterial', [], MAT),
        enabled: M(REN, 'get_enabled', [], 'System.Boolean'), setEnabled: M(REN, 'set_enabled', ['System.Boolean'], 'System.Void'),
        shadows: M(REN, 'set_shadowCastingMode', ['UnityEngine.Rendering.ShadowCastingMode'], 'System.Void'),
        receiveShadows: M(REN, 'set_receiveShadows', ['System.Boolean'], 'System.Void'),
        shader: M('UnityEngine.Shader', 'Find', ['System.String'], 'UnityEngine.Shader'),
        ctorMat: M(MAT, '.ctor', ['UnityEngine.Shader'], 'System.Void'),
        has: M(MAT, 'HasProperty', ['System.String'], 'System.Boolean'),
        setInt: M(MAT, 'SetInt', ['System.String', 'System.Int32'], 'System.Void'),
        getInt: M(MAT, 'GetInt', ['System.String'], 'System.Int32'),
        setColor: M(MAT, 'SetColor', ['System.String', 'UnityEngine.Color'], 'System.Void'),
        getColor: M(MAT, 'GetColor', ['System.String'], 'UnityEngine.Color'),
        queue: M(MAT, 'set_renderQueue', ['System.Int32'], 'System.Void'),
        queueRead: M(MAT, 'get_renderQueue', [], 'System.Int32', true),
        allowOcclusion: M(REN, 'set_allowOcclusionWhenDynamic', ['System.Boolean'], 'System.Void', true),
        getOcclusion: M(REN, 'get_allowOcclusionWhenDynamic', [], 'System.Boolean', true),
        ctorMesh: M(MESH, '.ctor', [], 'System.Void'), dynamic: M(MESH, 'MarkDynamic', [], 'System.Void'),
        vertices: M(MESH, 'set_vertices', ['UnityEngine.Vector3[]'], 'System.Void'),
        triangles: M(MESH, 'set_triangles', ['System.Int32[]'], 'System.Void'),
        colors: M(MESH, 'set_colors', ['UnityEngine.Color[]'], 'System.Void'),
        bounds: M(MESH, 'set_bounds', ['UnityEngine.Bounds'], 'System.Void'),
        vertexCount: M(MESH, 'get_vertexCount', [], 'System.Int32'),
        filter: M(MF, 'set_sharedMesh', [MESH], 'System.Void'), filterGet: M(MF, 'get_sharedMesh', [], MESH),
        main: M('UnityEngine.Camera', 'get_main', [], 'UnityEngine.Camera'),
        mask: M('UnityEngine.Camera', 'get_cullingMask', [], 'System.Int32'),
        project: M('UnityEngine.Camera', 'WorldToScreenPoint', ['UnityEngine.Vector3'], 'UnityEngine.Vector3'),
        width: M('UnityEngine.Screen', 'get_width', [], 'System.Int32'), height: M('UnityEngine.Screen', 'get_height', [], 'System.Int32'),
        scene: M(GO, 'get_scene', [], 'UnityEngine.SceneManagement.Scene'),
        inverse: M(T, 'get_worldToLocalMatrix', [], 'UnityEngine.Matrix4x4'),
        camEnabled: M('UnityEngine.Camera', 'get_enabled', [], 'System.Boolean'),
        pixelW: M('UnityEngine.Camera', 'get_pixelWidth', [], 'System.Int32'), pixelH: M('UnityEngine.Camera', 'get_pixelHeight', [], 'System.Int32'),
        components: M(GO, 'GetComponents', ['System.Type'], 'UnityEngine.Component[]'),
        sharedMesh: M(SMR, 'get_sharedMesh', [], MESH)
    };
    var S = globalThis.__fridmanRigView = {
        enabled: true, desired: true, phase: 'initializing', groups: [], skins: [], materials: [],
        pending: [], signature: null, scans: 0, updates: 0, nextScan: 0, nextUpdate: 0, nextReport: 0,
        initialized: false, errors: [], interval: 1 / 30, maxUpdateMs: 0, uniqueBones: 0, scanHandle: 0, refreshRequested: false, xraySettings: null,
        frameBudgetMs: 3, maxGroupsPerFrame: 4, poseCursor: 0, poseJobs: 0, poseWorkMs: 0, maxSingleRigMs: 0,
        lastPoseFrameMs: 0, maxServiceMs: 0, recentServiceMaxMs: 0, lastScanMs: 0, lastBuildMs: 0, lastReportMs: 0, debugMaterialCaches: false,
        lastFpsFrame: null, lastFpsTime: null, measuredFps: null, recentPoseMaxMs: 0,
        metrics: { poseFrameWindows: 0, poseFrameMs: 0, poseFrameMaxMs: 0, recentPoseMaxMs: 0, frameBudgetMs: 3, maxGroupsPerFrame: 4 },
        requestEnabled: function (value) { this.desired = !!value; },
        dispose: function () { this.desired = false; }
    };
    function setName(p, name) { C(A.setName, p, [R.string(name)]); }
    function go(name, active) { var p = R.create(GO); C(A.ctorGo, p, [R.string(name)]); if (active === false) C(A.active, p, [R.bool(false)]); return p; }
    function add(p, type) { return C(A.add, p, [R.type(type)]); }
    function getComp(p, type) { return C(A.component, p, [R.type(type)]); }
    function destroy(p) { if (R.alive(p)) C(A.destroy, null, [p]); }
    function same(a, b) { return R.ok(a) && R.ok(b) && a.equals(b); }
    function eachArray(a, fn) { for (var i = 0, n = R.arrayLen(a); i < n; i++) fn(R.arrayAt(a, i), i); }
    function isGhostArray(a) {
        var n = R.arrayLen(a); if (!n) return false;
        for (var i = 0; i < n; i++) { var p = R.arrayAt(a, i); if (!R.alive(p) || R.name(p) !== GHOST) return false; }
        return true;
    }
    function containsGhost(a) {
        var found = false;
        eachArray(a, function (m) { if (R.alive(m) && R.name(m) === GHOST) found = true; });
        return found;
    }
    function restoreOwnedMaterials(renderer, original) {
        var current = C(A.getMats, renderer), n = R.arrayLen(current), changed = false;
        if (!containsGhost(current)) return false;
        var copy = R.arrayNew(MAT, n), held = R.hold(copy);
        try {
            for (var i = 0; i < n; i++) {
                var mat = R.arrayAt(current, i);
                if (R.alive(mat) && R.name(mat) === GHOST) {
                    if (i >= R.arrayLen(original)) throw new Error('Cannot prove original material slot');
                    mat = R.arrayAt(original, i); changed = true;
                }
                R.arraySetRef(copy, i, mat);
            }
            if (changed) {
                C(A.setMats, renderer, [copy]);
                var back = C(A.getMats, renderer);
                if (R.arrayLen(back) !== n) throw new Error('Restore length readback mismatch');
                for (var j = 0; j < n; j++) {
                    var a = R.arrayAt(copy, j), b = R.arrayAt(back, j);
                    if (R.alive(a) !== R.alive(b) || (R.alive(a) && R.id(a) !== R.id(b))) throw new Error('Restore material readback mismatch');
                }
            }
        } finally { R.free(held); }
        return changed;
    }
    function paint() {
        var ui = globalThis.__fridmanDiagT3;
        if (ui && ui.paintRigButton) ui.paintRigButton(S.phase === 'error' ? 'RIG ERROR' : (S.enabled ? 'BONES ON' : 'BONES OFF'));
    }
    function recoverPrevious() {
        var all = C(A.all, null, [R.type(MR)]), restored = 0, removed = 0;
        eachArray(all, function (ren) {
            if (!R.alive(ren)) return;
            var name = R.name(ren);
            if (name && name.indexOf(BACKUP) === 0) {
                var bgo = C(A.getGo, ren), tr = C(A.getTr, bgo), par = C(A.parent, tr);
                if (!R.alive(par)) return;
                var parentGo = C(A.getGo, par), original = getComp(parentGo, SMR);
                if (!R.alive(original) || BACKUP + R.id(original) !== name) return;
                if (restoreOwnedMaterials(original, C(A.getMats, ren))) restored++;
                destroy(bgo); removed++;
            } else if (name && name.indexOf(VIEW) === 0) {
                var vgo = C(A.getGo, ren), filter = getComp(vgo, MF);
                if (R.alive(filter)) {
                    var mesh = C(A.filterGet, filter);
                    if (R.alive(mesh) && R.name(mesh) === name + '.Mesh') destroy(mesh);
                }
                destroy(vgo); removed++;
            }
        });
        // Destroy only exact material names owned by this module, after restoring skins.
        var mats = C(A.all, null, [R.type(MAT)]);
        eachArray(mats, function (mat) { if (R.alive(mat) && [GHOST, INK].indexOf(R.name(mat)) >= 0) destroy(mat); });
        R.log('RECOVER_OWN_OBJECTS', { restoredSkins: restored, removedOwnObjects: removed });
    }
    function inspectSkinState() {
        var arr = C(A.find, null, [R.type(SMR), R.bool(false)]), owned = [];
        var mats = C(A.all, null, [R.type(MAT)]);
        eachArray(mats, function (mat) { if (R.alive(mat) && [GHOST, INK].indexOf(R.name(mat)) >= 0) owned.push({ id: R.id(mat), name: R.name(mat) }); });
        R.log('PREEXISTING_MATERIAL_STATE', { renderers: R.arrayLen(arr), liveOwnedMaterials: owned });
        eachArray(arr, function (ren) {
            var slots = []; eachArray(C(A.getMats, ren), function (mat) { slots.push(R.alive(mat) ? { id: R.id(mat), name: R.name(mat) } : null); });
            R.log('PREEXISTING_SKIN', { id: R.id(ren), name: R.name(ren), enabled: C(A.enabled, ren, null, 'bool'), materials: slots });
            if (S.debugMaterialCaches && R.describeMaterialFields) {
                var node = C(A.getTr, C(A.getGo, ren)), depth = 0;
                while (R.alive(node) && depth++ < 6) {
                    var ownerGo = C(A.getGo, node), comp = C(A.components, ownerGo, [R.type('UnityEngine.Component')]), ch = R.hold(comp);
                    try { eachArray(comp, function (component) { if (R.alive(component)) { var fields = R.describeMaterialFields(component); if (fields.fields.length) R.log('OWNED_COMPONENT_MATERIAL_CACHE', { rendererId: R.id(ren), gameObject: R.name(ownerGo), data: fields }); } }); }
                    finally { R.free(ch); }
                    node = C(A.parent, node);
                }
            }
        });
    }
    function ensureMaterials() {
        if (R.alive(R.get(S.inkMaterial)) && R.alive(R.get(S.ghostMaterial))) return;
        S.materials.forEach(function (h) { destroy(R.get(h)); R.free(h); }); S.materials = [];
        var ink = material(INK, [0.2, 1, 0.32, 1], 0, 5000, 8); // Always visible over clothing and 3D geometry; never writes depth.
        material(GHOST, [0.22, 0.65, 0.9, 0.035], 0, 3000);
        S.inkMaterial = S.materials[0]; S.ghostMaterial = S.materials[1];
        if (R.enableAliveReader) R.enableAliveReader(ink);
    }
    function material(name, rgba, zwrite, queue, depthMode) {
        depthMode = depthMode === undefined ? 4 : depthMode;
        var shader = C(A.shader, null, [R.string('Hidden/Internal-Colored')]);
        if (!R.alive(shader)) throw new Error('Verified bone shader unavailable');
        var mat = R.create(MAT), h = R.hold(mat); S.materials.push(h);
        C(A.ctorMat, mat, [shader]); setName(mat, name);
        C(A.hideFlags, mat, [R.i32(32)]); // DontUnloadUnusedAsset: these are owned runtime visualization materials.
        if ((C(A.getHideFlags, mat, null, 'int') & 32) !== 32) throw new Error('Runtime material lifetime flag readback failed');
        ['_Color', '_SrcBlend', '_DstBlend', '_Cull', '_ZWrite', '_ZTest'].forEach(function (key) {
            if (!C(A.has, mat, [R.string(key)], 'bool')) throw new Error('Missing shader property ' + key);
        });
        [['_SrcBlend', 5], ['_DstBlend', 10], ['_Cull', 0], ['_ZWrite', zwrite], ['_ZTest', depthMode]].forEach(function (pair) {
            C(A.setInt, mat, [R.string(pair[0]), R.i32(pair[1])]);
        });
        C(A.setColor, mat, [R.string('_Color'), R.color(rgba[0], rgba[1], rgba[2], rgba[3])]);
        C(A.queue, mat, [R.i32(queue)]);
        var actualDepth = C(A.getInt, mat, [R.string('_ZTest')], 'int'), actualWrite = C(A.getInt, mat, [R.string('_ZWrite')], 'int');
        if (actualDepth !== depthMode) throw new Error('Depth-test readback mismatch');
        if (actualWrite !== zwrite) throw new Error('Depth-write readback mismatch');
        var actualQueue = A.queueRead ? C(A.queueRead, mat, null, 'int') : null;
        if (actualQueue !== null && actualQueue !== queue) throw new Error('Render-queue readback mismatch');
        var color = C(A.getColor, mat, [R.string('_Color')], 'value'), alpha = color.add(12).readFloat();
        if (Math.abs(alpha - rgba[3]) > 0.001) throw new Error('Material alpha readback mismatch');
        var settings = { name: name, shader: 'Hidden/Internal-Colored', depthTest: actualDepth === 8 ? 'Always' : 'LEqual',
            zTest: actualDepth, zWrite: actualWrite, alpha: alpha, renderQueue: queue, renderQueueReadback: actualQueue, throughWalls: actualDepth === 8 };
        if (name === INK) S.xraySettings = settings;
        R.log('MATERIAL_READY', settings);
        return mat;
    }
    function backupSkin(renderer) {
        var id = R.id(renderer);
        for (var n = 0; n < S.skins.length; n++) if (S.skins[n].id === id) return;
        if (!R.alive(R.get(S.ghostMaterial)) || !R.alive(R.get(S.inkMaterial))) throw new Error('Owned visualization material was unloaded before apply');
        var original = C(A.getMats, renderer), count = R.arrayLen(original);
        if (!count) return;
        if (containsGhost(original)) throw new Error('Unrecovered skin; refusing to overwrite backup');
        var nullSlots = 0, originalNames = [];
        eachArray(original, function (m) { if (R.alive(m)) originalNames.push(R.name(m)); else { nullSlots++; originalNames.push(null); } });
        R.log('SKIN_BASELINE', { id: id, name: R.name(renderer), slots: count, nullSlots: nullSlots, originalMaterialNames: originalNames });
        var rec = { id: id, renderer: R.hold(renderer), original: R.hold(original), backup: 0, ghost: 0 };
        S.skins.push(rec); // Track the record before the first mutation, for exception rollback.
        var parentGo = C(A.getGo, renderer), bgo = go(BACKUP + id, false); rec.backup = R.hold(bgo);
        var backup = add(bgo, MR); C(A.setEnabled, backup, [R.bool(false)]); C(A.setMats, backup, [original]);
        C(A.parentSet, C(A.getTr, bgo), [C(A.getTr, parentGo), R.bool(false)]);
        var ghost = R.arrayNew(MAT, count); rec.ghost = R.hold(ghost);
        for (var i = 0; i < count; i++) R.arraySetRef(ghost, i, R.get(S.ghostMaterial));
        C(A.setMats, renderer, [ghost]);
        var readback = C(A.getMats, renderer);
        if (!isGhostArray(readback)) {
            var actual = []; eachArray(readback, function (m) { actual.push(R.alive(m) ? { id: R.id(m), name: R.name(m) } : null); });
            // Undo this exact, synchronous failed write, even if the renderer returned null or cloned slots.
            C(A.setMats, renderer, [original]);
            var restored = C(A.getMats, renderer);
            if (R.arrayLen(restored) !== count) throw new Error('Failed apply: original slot count could not be restored');
            for (var b = 0; b < count; b++) {
                var x = R.arrayAt(original, b), y = R.arrayAt(restored, b);
                if (R.alive(x) !== R.alive(y) || (R.alive(x) && R.id(x) !== R.id(y))) throw new Error('Failed apply: original materials could not be restored');
            }
            throw new Error('Ghost skin readback failed; synchronous originals restored; actual=' + JSON.stringify(actual));
        }
    }
    function restoreSkins() {
        var restored = 0;
        S.skins.forEach(function (s) {
            var ren = R.get(s.renderer);
            if (R.alive(ren) && restoreOwnedMaterials(ren, R.get(s.original))) restored++;
            destroy(R.get(s.backup));
            [s.renderer, s.original, s.backup, s.ghost].forEach(R.free);
        });
        S.skins = [];
        return restored;
    }
    function releaseGroups() {
        S.groups.forEach(function (g) {
            destroy(R.get(g.go)); destroy(R.get(g.mesh));
            g.nodes.forEach(function (b) { R.free(b.handle); });
            [g.go, g.mesh, g.verts, g.tris, g.colors, g.sourceTr, g.renderer].forEach(R.free);
        });
        S.pending.forEach(function (source) { R.free(source.rootHandle); });
        S.groups = []; S.pending = []; S.poseCursor = 0;
        R.free(S.scanHandle); S.scanHandle = 0;
    }
    function cleanup() { var restored = restoreSkins(); releaseGroups(); S.uniqueBones = 0; return restored; }
    function ancestors(p) {
        var out = [], seen = {};
        for (var n = 0; R.alive(p) && n < 96; n++) {
            var id = R.id(p); if (seen[id]) throw new Error('Cyclic Transform hierarchy');
            seen[id] = true; out.push({ p: p, id: id }); p = C(A.parent, p);
        }
        return out;
    }
    function commonAncestor(bones) {
        var first = ancestors(bones[0]);
        var allowed = {}; first.forEach(function (p) { allowed[p.id] = true; });
        for (var i = 1; i < bones.length; i++) {
            var seen = {}; ancestors(bones[i]).forEach(function (p) { seen[p.id] = true; });
            Object.keys(allowed).forEach(function (id) { if (!seen[id]) delete allowed[id]; });
        }
        for (var j = 0; j < first.length; j++) if (allowed[first[j].id]) return first[j].p;
        throw new Error('No common animation root');
    }
    function discover(arr) {
        var raw = {}, arrays = [];
        try {
        eachArray(arr, function (ren) {
            var bones = C(A.bones, ren), n = R.arrayLen(bones); if (!n) return;
            arrays.push(R.hold(bones));
            var root = C(A.root, ren), key = root ? String(R.id(root)) : 'r' + R.id(ren);
            var g = raw[key] || (raw[key] = { renderers: [], bones: [], ids: {} });
            g.renderers.push(ren);
            eachArray(bones, function (p) { if (R.alive(p) && !g.ids[R.id(p)]) { g.ids[R.id(p)] = true; g.bones.push(p); } });
        });
        var groups = Object.keys(raw).map(function (id) { var g = raw[id]; g.root = commonAncestor(g.bones); g.rootId = R.id(g.root); return g; });
        groups.forEach(function (g, index) {
            for (var j = 0; j < groups.length; j++) {
                if (j === index || groups[j].merged) continue;
                var parent = groups[j];
                if (g.rootId === parent.rootId && j > index) continue;
                var nested = ancestors(g.root).some(function (x) { return x.id === parent.rootId; });
                if (nested) { parent.renderers = parent.renderers.concat(g.renderers); g.merged = true; break; }
            }
        });
        var result = groups.filter(function (g) { return !g.merged; });
        result.forEach(function (g) { g.rootHandle = R.hold(g.root); });
        R.log('DISCOVERY', { rendererCount: R.arrayLen(arr), rawSkinGroups: groups.length, independentRigs: result.length });
        return result;
        } finally { arrays.forEach(R.free); }
    }
    function hierarchy(root) {
        var nodes = [], parents = [], known = {};
        function walk(p, parent) {
            if (!R.alive(p)) return;
            var name = R.name(p) || '';
            if (name.indexOf(PREFIX) === 0 || name.indexOf('FridMan.') === 0) return;
            var id = R.id(p); if (known[id]) return;
            if (nodes.length >= 2048) throw new Error('Rig hierarchy exceeds safety limit; nothing is truncated');
            known[id] = true;
            var at = nodes.length;
            nodes.push({ handle: R.hold(p), id: id, name: name }); parents.push(parent);
            for (var c = 0, n = C(A.childCount, p, null, 'int'); c < n; c++) walk(C(A.child, p, [R.i32(c)]), at);
        }
        try { walk(root, -1); } catch (e) { nodes.forEach(function (n) { R.free(n.handle); }); throw e; }
        return { nodes: nodes, parents: parents };
    }
    function updateGroup(g) {
        if (!R.alive(R.get(g.go)) || !R.alive(R.get(g.nodes[0].handle))) { S.refreshRequested = true; return false; }
        var points = g.points;
        if (g.nativeGeometry && R.readGeometryBatch) {
            var nativeInverse = C(A.inverse, R.get(g.sourceTr), null, 'value');
            // Copy the boxed inverse before invoking any further managed getters.
            g.nativeInverse.writeByteArray(nativeInverse.readByteArray(64));
            if (!R.readGeometryBatch(g.nativeGeometry, g.nativeInverse, points)) { S.refreshRequested = true; return false; }
            var nativeVerts = R.get(g.verts), nativeMesh = R.get(g.mesh);
            nativeVerts.add(32).writeByteArray(g.nativeGeometry.outVertices.readByteArray(g.spec.vertexCount * 12));
            C(A.vertices, nativeMesh, [nativeVerts]); C(A.bounds, nativeMesh, [g.nativeGeometry.outBounds]);
            g.updates++; return true;
        }
        if (g.batch && R.readPositionBatch) {
            if (!R.readPositionBatch(g.batch, points)) { S.refreshRequested = true; return false; }
        } else {
            for (var b = 0; b < g.nodes.length; b++) {
                var p = R.get(g.nodes[b].handle);
                if (!R.alive(p)) { S.refreshRequested = true; return false; }
                points[b] = R.position(p);
            }
        }
        var inverse = C(A.inverse, R.get(g.sourceTr), null, 'value'), matrix = g.inverseMatrix;
        for (var mi = 0; mi < 16; mi++) matrix[mi] = inverse.add(mi * 4).readFloat();
        var geom = G.build(g.spec, points, 0.026, 0.016, matrix, g.geometry), va = R.get(g.verts), mesh = R.get(g.mesh);
        va.add(32).writeByteArray(geom.vertices.buffer);
        C(A.vertices, mesh, [va]);
        var bounds = g.boundsBuffer;
        // Bounds stores center and extents (not size).
        for (var n = 0; n < 3; n++) { bounds.add(n * 4).writeFloat(geom.center[n]); bounds.add(12 + n * 4).writeFloat(geom.size[n] / 2); }
        C(A.bounds, mesh, [bounds]);
        g.points = points; g.updates++;
        return true;
    }
    function createGroup(source, now) {
        var h;
        try { h = hierarchy(R.get(source.rootHandle)); } finally { R.free(source.rootHandle); source.rootHandle = 0; }
        var g = { nodes: h.nodes, spec: G.layout(h.parents), go: 0, mesh: 0, verts: 0, tris: 0, colors: 0, renderer: 0, occlusionDisabled: null, updates: 0, rootId: source.rootId };
        S.groups.push(g); // Rollback owns every subsequently allocated object.
        if (!g.nodes.length) throw new Error('Empty rig');
        if (!R.position) R.enablePositionReader(R.get(g.nodes[0].handle));
        g.points = g.nodes.map(function () { return [0, 0, 0]; }); g.inverseMatrix = new Array(16);
        g.boundsBuffer = Memory.alloc(24); g.geometry = { vertices: new Float32Array(g.spec.vertexCount * 3), center: [0, 0, 0], size: [0, 0, 0] };
        g.batch = R.makePositionBatch ? R.makePositionBatch(g.nodes.map(function (node) { return node.handle; })) : null;
        g.nativeGeometry = g.batch && R.makeGeometryBatch ? R.makeGeometryBatch(g.batch, g.spec) : null;
        g.nativeInverse = g.nativeGeometry ? Memory.alloc(64) : null;
        g.nextPose = now + S.interval; g.ready = false; g.lastReportTime = now; g.lastReportUpdates = 0;
        var vg = go(VIEW + source.rootId, false); g.go = R.hold(vg);
        var renderer = add(vg, MR), filter = add(vg, MF);
        g.renderer = R.hold(renderer);
        if (A.allowOcclusion) {
            C(A.allowOcclusion, renderer, [R.bool(false)]);
            if (A.getOcclusion) {
                if (C(A.getOcclusion, renderer, null, 'bool') !== false) throw new Error('Own renderer occlusion readback mismatch');
                g.occlusionDisabled = true;
            } else g.occlusionDisabled = 'setter_applied_getter_stripped';
            R.log('OWN_OCCLUSION_CONFIGURED', { rootId: source.rootId, setterApplied: true, getterAvailable: !!A.getOcclusion, disabled: g.occlusionDisabled });
        } else {
            if (A.getOcclusion && C(A.getOcclusion, renderer, null, 'bool') === false) g.occlusionDisabled = true;
            R.log('OWN_DYNAMIC_OCCLUSION_SETTER_UNAVAILABLE', { rootId: source.rootId, getterAvailable: !!A.getOcclusion, disabled: g.occlusionDisabled, materialStillUsesAlwaysDepth: true });
        }
        var mesh = R.create(MESH); g.mesh = R.hold(mesh); C(A.ctorMesh, mesh); setName(mesh, VIEW + source.rootId + '.Mesh'); C(A.dynamic, mesh);
        C(A.filter, filter, [mesh]); C(A.setMat, renderer, [R.get(S.inkMaterial)]);
        C(A.shadows, renderer, [R.i32(0)]); C(A.receiveShadows, renderer, [R.bool(false)]);
        var originGo = C(A.getGo, source.renderers[0]), layer = C(A.layer, originGo, null, 'int');
        C(A.setLayer, vg, [R.i32(layer)]); g.layer = layer;
        // Parenting an OWNED object is supported in this stripped player and moves it into the source scene.
        // Geometry is transformed into this parent's local space each frame; animation bones are never reparented.
        var sourceTransform = C(A.getTr, originGo); g.sourceTr = R.hold(sourceTransform);
        C(A.parentSet, C(A.getTr, vg), [sourceTransform, R.bool(false)]);
        var sceneHandle = C(A.scene, originGo, null, 'value').readS32();
        if (C(A.scene, vg, null, 'value').readS32() !== sceneHandle) throw new Error('Rig scene placement readback mismatch');
        g.sceneHandle = sceneHandle;
        g.verts = R.hold(R.arrayNew('UnityEngine.Vector3', g.spec.vertexCount));
        g.tris = R.hold(R.arrayNew('System.Int32', g.spec.triangles.length));
        g.colors = R.hold(R.arrayNew('UnityEngine.Color', g.spec.vertexCount));
        R.get(g.tris).add(32).writeByteArray(g.spec.triangles.buffer);
        var white = new Float32Array(g.spec.vertexCount * 4); white.fill(1);
        R.get(g.colors).add(32).writeByteArray(white.buffer);
        if (!updateGroup(g)) return;
        C(A.triangles, mesh, [R.get(g.tris)]); C(A.colors, mesh, [R.get(g.colors)]);
        if (C(A.vertexCount, mesh, null, 'int') !== g.spec.vertexCount) throw new Error('Bone mesh vertex readback failed');
        C(A.active, vg, [R.bool(true)]); g.ready = true;
        source.renderers.forEach(backupSkin);
        R.log('RIG_VISIBLE', { root: g.nodes[0].name, rootId: source.rootId, nodes: g.nodes.length, boneLinks: g.spec.edges.length,
            vertices: g.spec.vertexCount, skinRenderers: source.renderers.length, enabled: C(A.enabled, renderer, null, 'bool'), worldSpace: true, positionReader: R.positionReaderMode || 'direct-validated-staggered', geometryBuilder: g.nativeGeometry ? 'native-octahedra' : 'js-reference', sceneHandle: g.sceneHandle, layer: layer, throughObjects: true, dynamicOcclusionDisabled: g.occlusionDisabled, sampleBoneNames: g.nodes.slice(0, 8).map(function (n) { return n.name; }) });
    }
    function updateBudgeted(now) {
        var started = Date.now(), visited = 0, jobs = 0, count = S.groups.length;
        while (visited < count && jobs < S.maxGroupsPerFrame) {
            var index = S.poseCursor % count, g = S.groups[index];
            S.poseCursor = (index + 1) % count; visited++;
            if (!g.ready || now + 0.001 < g.nextPose) continue; // 1ms tolerance avoids a whole-frame delay from clock jitter.
            var before = Date.now();
            if (!updateGroup(g)) break;
            var cost = Date.now() - before;
            if (cost > S.maxSingleRigMs) S.maxSingleRigMs = cost;
            g.nextPose = now + S.interval; // No late catch-up loops or work queues.
            S.poseJobs++; jobs++;
            if (Date.now() - started >= S.frameBudgetMs) break;
        }
        if (jobs) {
            var ms = Date.now() - started;
            S.updates++; S.poseWorkMs += ms; S.lastPoseFrameMs = ms;
            if (ms > S.maxUpdateMs) S.maxUpdateMs = ms;
            if (ms > S.recentPoseMaxMs) S.recentPoseMaxMs = ms;
            S.metrics.poseFrameWindows++; S.metrics.poseFrameMs += ms;
            if (ms > S.metrics.poseFrameMaxMs) S.metrics.poseFrameMaxMs = ms;
        }
    }
    function scanSignature(arr) {
        var ids = []; eachArray(arr, function (r) { ids.push(R.id(r)); });
        ids.sort(function (a, b) { return a - b; }); return ids.join(',');
    }
    function report(frame, now) {
        var ids = {}, onScreen = 0, camera = C(A.main), mask = camera ? C(A.mask, camera, null, 'int') : null;
        var w = C(A.width, null, null, 'int'), h = C(A.height, null, null, 'int');
        S.groups.forEach(function (g) {
            g.nodes.forEach(function (b) { ids[b.id] = true; });
            if (camera && g.points) {
                var p = g.points[Math.min(3, g.points.length - 1)], q = C(A.project, camera, [R.vector(p[0], p[1], p[2])], 'value');
                if (q.add(8).readFloat() > 0 && q.readFloat() >= 0 && q.readFloat() <= w && q.add(4).readFloat() >= 0 && q.add(4).readFloat() <= h && ((mask >>> g.layer) & 1)) onScreen++;
            }
        });
        var cameraViews = [], cameras = C(A.find, null, [R.type('UnityEngine.Camera'), R.bool(false)]), cameraLease = R.hold(cameras);
        eachArray(cameras, function (cam) {
            if (!C(A.camEnabled, cam, null, 'bool')) return;
            var cm = C(A.mask, cam, null, 'int'), cw = C(A.pixelW, cam, null, 'int'), ch = C(A.pixelH, cam, null, 'int'), visible = 0;
            S.groups.forEach(function (g) {
                if (!g.points || !((cm >>> g.layer) & 1)) return;
                var p = g.points[0], q = C(A.project, cam, [R.vector(p[0], p[1], p[2])], 'value');
                if (q.add(8).readFloat() > 0 && q.readFloat() >= 0 && q.readFloat() <= cw && q.add(4).readFloat() >= 0 && q.add(4).readFloat() <= ch) visible++;
            });
            if (visible) cameraViews.push({ camera: R.name(cam), rigsInViewport: visible, targetSize: [cw, ch] });
        });
        R.free(cameraLease);
        S.uniqueBones = Object.keys(ids).length;
        var applied = 0;
        S.skins.forEach(function (s) { var ren = R.get(s.renderer); if (R.alive(ren) && isGhostArray(C(A.getMats, ren))) applied++; });
        var first = S.groups[0], poseHz = S.groups.map(function (g) {
            var elapsed = now - g.lastReportTime, hz = elapsed > 0 ? (g.updates - g.lastReportUpdates) / elapsed : null;
            g.lastReportTime = now; g.lastReportUpdates = g.updates; return hz;
        });
        R.log('STATUS', { phase: S.phase, enabled: S.enabled, rigs: S.groups.length, uniqueRigNodes: S.uniqueBones, skinBackups: S.skins.length, ghostSkinsReadback: applied,
            firstRigSample: first && first.points ? { node: first.nodes[0].name, position: first.points[0], meshVerticesReadback: C(A.vertexCount, R.get(first.mesh), null, 'int'), updates: first.updates } : null,
            updates: S.updates, frame: frame, intervalSeconds: S.interval, maxUpdateMs: S.maxUpdateMs,
            performance: { positionReader: R.positionReaderMode || 'direct-validated-staggered',
                geometryBuilder: R.geometryBuilderMode || 'js-reference', nativeGeometryRigs: S.groups.filter(function (g) { return !!g.nativeGeometry; }).length,
                targetPoseHz: 1 / S.interval, observedPerRigPoseHz: poseHz, frameBudgetMs: S.frameBudgetMs,
                maxGroupsPerFrame: S.maxGroupsPerFrame, poseJobs: S.poseJobs, poseWorkMs: S.poseWorkMs,
                meanPoseMs: S.poseJobs ? S.poseWorkMs / S.poseJobs : 0, maxSingleRigMs: S.maxSingleRigMs,
                recentPoseFrameMaxMs: S.recentPoseMaxMs, measuredGameFps: S.measuredFps,
                maxServiceMsIncludingStartup: S.maxServiceMs, recentServiceMaxMs: S.recentServiceMaxMs,
                lastScanMs: S.lastScanMs, lastBuildMs: S.lastBuildMs, lastReportMs: S.lastReportMs,
                perRigPoseCounts: S.groups.map(function (g) { return g.updates; }), allRigsRetained: true, reusedGeometryBuffers: true },
            camera: camera ? R.name(camera) : null, sampledRigsInViewport: onScreen, otherCameraViews: cameraViews, screen: [w, h], errors: S.errors.length,
            rigTransformsModified: false, gameplayModified: false, depthTest: 'Always', throughObjects: true,
            xraySettings: S.xraySettings, ownRenderersOcclusionSetterApplied: S.groups.filter(function (g) { return g.occlusionDisabled === true || g.occlusionDisabled === 'setter_applied_getter_stripped'; }).length,
            ownRenderersOcclusionDisabled: S.groups.filter(function (g) { return g.occlusionDisabled === true; }).length,
            pixelAppearanceVerified: false });
    }
    R.install(function (now, frame) {
        var tickStarted = Date.now();
        try {
            if (S.phase === 'error') return; // Initialization failures must never auto-retry on every frame.
            if (!S.initialized) {
                inspectSkinState();
                recoverPrevious();
                ensureMaterials();
                S.initialized = true; S.phase = 'discovering';
            }
            if (S.desired !== S.enabled) {
                S.enabled = S.desired;
                if (!S.enabled) { var n = cleanup(); S.phase = 'off'; R.log('OFF_RESTORED', { skins: n }); }
                else { S.signature = null; S.nextScan = 0; S.phase = 'discovering'; R.log('ON_REQUESTED'); }
                paint();
            }
            if (!S.enabled || S.phase === 'error') return;
            if (S.lastFpsTime === null) { S.lastFpsTime = now; S.lastFpsFrame = frame; }
            else if (now - S.lastFpsTime >= 2) {
                S.measuredFps = (frame - S.lastFpsFrame) / (now - S.lastFpsTime);
                S.lastFpsTime = now; S.lastFpsFrame = frame;
            }
            if (S.refreshRequested) { cleanup(); S.refreshRequested = false; S.signature = null; S.nextScan = 0; S.phase = 'discovering'; R.log('SCENE_OR_RIG_CHANGED'); }
            if (now >= S.nextScan && !S.pending.length) {
                var scanStarted = Date.now();
                S.nextScan = now + 2; S.scans++;
                var arr = C(A.find, null, [R.type(SMR), R.bool(false)]), sig = scanSignature(arr);
                if (R.arrayLen(arr) > 2048) throw new Error('Too many skin renderers');
                if (sig !== S.signature) {
                    var freshScan = R.hold(arr);
                    cleanup(); ensureMaterials(); S.scanHandle = freshScan; S.signature = sig; S.pending = discover(R.get(S.scanHandle)); S.phase = 'building';
                }
                S.lastScanMs = Date.now() - scanStarted;
            }
            if (S.pending.length) {
                var buildStarted = Date.now(); createGroup(S.pending.shift(), now); S.lastBuildMs = Date.now() - buildStarted;
                if (!S.pending.length) { S.phase = 'visible'; paint(); S.nextReport = now + 2; }
            }
            if (S.groups.length && !S.pending.length) updateBudgeted(now);
            if (now >= S.nextReport && !S.pending.length) {
                var reportStarted = Date.now(); report(frame, now); S.lastReportMs = Date.now() - reportStarted; S.nextReport = now + 12;
                S.metrics.recentPoseMaxMs = S.recentPoseMaxMs; S.recentPoseMaxMs = 0; S.recentServiceMaxMs = 0;
            }
        } catch (e) {
            S.errors.push(String(e.stack || e)); S.enabled = false; S.desired = false; S.phase = 'error';
            var rollback;
            try { rollback = cleanup(); } catch (restoreError) { rollback = 'restore error: ' + String(restoreError); }
            R.log('ERROR_ROLLED_BACK', { error: String(e.stack || e), restoredSkins: rollback }); paint();
        } finally {
            var serviceMs = Date.now() - tickStarted;
            if (serviceMs > S.maxServiceMs) S.maxServiceMs = serviceMs;
            if (serviceMs > S.recentServiceMaxMs) S.recentServiceMaxMs = serviceMs;
        }
    });
})();


/* Preserve fresh native user choices.31alias is only for the BYTE-UNCHANGED31panel/menu. No FPS cap write. */
(function(){'use strict';var boot={"aimDesired": true, "bonesDesired": false, "settings": {"tau": 0.05, "speed": 9999, "deadzone": 0}, "menuHidden": true, "settingsPanel": {"visible": true, "openRequested": true, "dirty": false, "editor": null, "draft": {"tau": "0.05", "speed": "9999", "deadzone": "0"}}, "predecessorSha256": "7a33f4031466d8e15cb9a52fbfa34eba21f00e41b1e43285bc3cc501ae20c8dd", "predecessorInjection": "063214f1-8a2a-4886-9176-01ca34da8dcd", "choiceSnapshotSeq": 14173, "panelSnapshotSeq": 14133, "fpsCapNotWritten": 60};var b=globalThis.__fridmanRigView;if(!b)throw new Error('BONES dependency');b.requestEnabled(boot.bonesDesired);globalThis.__fridmanAimBoot32=boot;globalThis.__fridmanAimBoot31=boot;})();


/* Soft aim math only. No Unity/Frida access or writes. */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.__fridmanAimMath = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    var DEG = 180 / Math.PI;
    function finite(v) { return typeof v === 'number' && Number.isFinite(v); }
    function vec(v, n) { return Array.isArray(v) && v.length === n && v.every(finite); }
    function wrap(v) { return ((v + 180) % 360 + 360) % 360 - 180; }
    function angles(direction) {
        if (!vec(direction, 3)) return null;
        var horizontal = Math.hypot(direction[0], direction[2]);
        if (Math.hypot(horizontal, direction[1]) < 0.00001) return null;
        return [Math.atan2(direction[0], direction[2]) * DEG, -Math.atan2(direction[1], horizontal) * DEG];
    }
    function error(cameraPosition, cameraEuler, point) {
        if (!vec(cameraPosition, 3) || !vec(cameraEuler, 3) || !vec(point, 3) || Math.abs(wrap(cameraEuler[2])) > 4) return null;
        var d = point.map(function (v, i) { return v - cameraPosition[i]; }), a = angles(d);
        if (!a) return null;
        var e = [wrap(a[0] - cameraEuler[1]), wrap(a[1] - cameraEuler[0])];
        return { degrees: e, distance: Math.hypot(d[0], d[1], d[2]), angle: Math.hypot(e[0], e[1]) };
    }
    // Target ranking is 3-D PLAYER-root distance, not camera/chest distance or crosshair angle.
    // Renderer visibility/frustum bits are diagnostic only: a clear target behind is allowed.
    function eligible(a, localId) {
        return !!a && Number.isInteger(a.id) && a.id > 0 && a.id !== localId &&
            a.local === false && a.enemy === true && a.dead === false && a.healthDead === false &&
            a.active === true && a.pointBlocked === false && vec(a.point, 3) &&
            finite(a.playerDistance) && a.playerDistance >= 0 && a.error &&
            vec(a.error.degrees, 2) && finite(a.error.angle) && finite(a.error.distance);
    }
    function select(candidates, localId, currentId, now, opts) {
        var best = null;
        candidates.forEach(function (a) {
            if (!a || !finite(a.at) || now < a.at || now - a.at > opts.maxAge || !eligible(a, localId)) return;
            if (!best || a.playerDistance < best.playerDistance ||
                (a.playerDistance === best.playerDistance && (a.id === currentId ||
                (best.id !== currentId && a.id < best.id)))) best = a;
        });
        return best; // No angular stickiness may hold a farther opponent over a nearer one.
    }
    function manual(look, gyro, touched) {
        return touched !== false || !vec(look, 2) || !vec(gyro, 2) || Math.hypot(look[0], look[1]) > 0.0001 || Math.hypot(gyro[0], gyro[1]) > 0.0001;
    }
    function step(errorDegrees, dt, opts) {
        if (!vec(errorDegrees, 2) || !finite(dt) || dt <= 0 || dt > 0.1) return [0, 0];
        dt = Math.min(dt, 1 / 30);
        var length = Math.hypot(errorDegrees[0], errorDegrees[1]);
        if (length <= opts.deadzone || opts.speed === 0 || opts.speed * dt === 0) return [0, 0];
        // At the original speed12, the response curve is unchanged. SPEED now scales
        // the response too, so it remains effective below the angular-rate ceiling.
        // No arbitrary value caps. tau=0 is immediate response; speed=0 is an explicit zero rate.
        var scaled = opts.tau === 0 ? Infinity : (dt / opts.tau) * (opts.speed / 12);
        if (opts.tau !== 0 && (!Number.isFinite(scaled) || scaled === 0))
            scaled = Math.exp(Math.log(dt) + Math.log(opts.speed) - Math.log(12) - Math.log(opts.tau));
        var response = -Math.expm1(-scaled);
        var amount = Math.min(length * response, opts.speed * dt, length - opts.deadzone);
        return errorDegrees.map(function (v) { return v / length * amount; });
    }
    function inputFor(stepDegrees, gains) {
        if (!vec(stepDegrees, 2) || !vec(gains, 2) || gains.some(function (v) { return Math.abs(v) < 0.000001; })) return null;
        // A normal look delta is not a normalized movement stick. Both axes use
        // the same division, with native sign/sensitivity preserved.
        var result = stepDegrees.map(function (v, i) { return v / gains[i]; });
        return vec(result, 2) ? result : null;
    }
    return { finite: finite, vec: vec, wrap: wrap, angles: angles, error: error, eligible: eligible, select: select, manual: manual, step: step, inputFor: inputFor };
});


/* User-editable soft-aim options. Pure JavaScript; no Unity access or game writes.
 * Validation only rejects a malformed draft. It never changes AIM ON/OFF.
 */
(function (root, factory) {
    'use strict';
    var api = factory();
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.__fridmanAimSettings = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    'use strict';
    var specs = [
        { key: 'tau', label: 'smooth (s)', initial: 0.32, step: 0.05 },
        { key: 'speed', label: 'speed (deg/s)', initial: 12, step: 1 },
        { key: 'deadzone', label: 'deadzone (deg)', initial: 0.18, step: 0.05 }
    ];
    specs.forEach(Object.freeze); Object.freeze(specs);
    function spec(key) { return specs.find(function (s) { return s.key === key; }) || null; }
    function defaults() { var out = {}; specs.forEach(function (s) { out[s.key] = s.initial; }); return out; }
    function parse(value) {
        if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? value : null;
        if (typeof value !== 'string') return null;
        var text = value.trim().replace(',', '.');
        if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text)) return null;
        var number = Number(text); return Number.isFinite(number) && number >= 0 ? number : null;
    }
    function format(key, value) {
        var s = spec(key); if (!s || !Number.isFinite(value)) return '';
        return String(value); // Do not round away values entered by the user.
    }
    function create(initial) {
        var values = defaults(); values.maxAge = 0.11;
        var revision = 0;
        function snapshot() { var out = {}; specs.forEach(function (s) { out[s.key] = values[s.key]; }); return out; }
        function apply(patch) {
            if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, error: 'Enter numeric values.' };
            var next = snapshot(), keys = Object.keys(patch), error = null;
            keys.forEach(function (key) {
                var s = spec(key), number = parse(patch[key]);
                if (!s) { error = 'Unknown setting: ' + key; return; }
                if (number === null) { error = s.label + ': enter a finite number, 0 or above.'; return; }
                next[key] = number;
            });
            if (error) return { ok: false, error: error, values: snapshot() };
            var changed = specs.some(function (s) { return next[s.key] !== values[s.key]; });
            specs.forEach(function (s) { values[s.key] = next[s.key]; });
            if (changed) revision++;
            return { ok: true, changed: changed, revision: revision, values: snapshot() };
        }
        function nudge(key, text, direction) {
            var s = spec(key); if (!s || (direction !== -1 && direction !== 1)) return null;
            var n = parse(text); if (n === null) n = values[key];
            var next = Math.max(0, n + direction * s.step);
            return format(key, Number.isFinite(next) ? next : n);
        }
        var initialResult = initial ? apply(initial) : { ok: true };
        return { values: values, specs: specs, snapshot: snapshot, defaults: defaults, apply: apply, nudge: nudge, format: format,
            revision: function () { return revision; }, initialValid: initialResult.ok };
    }
    return { specs: specs, spec: spec, defaults: defaults, parse: parse, format: format, create: create };
});


/* Temporary look delta within the game's OWN mobile rotate dispatch.
 * Dependencies read/write are exact, signature-checked field APIs supplied by the adapter.
 * Always preserves the incoming manual value and verifies restoration; never calls shoot/key APIs. */
(function (root, factory) {
    'use strict';
    if (typeof module !== 'undefined' && module.exports) module.exports = factory;
    else root.__fridmanAimTransaction = factory;
})(typeof globalThis !== 'undefined' ? globalThis : this, function (read, write) {
    'use strict';
    var active = null;
    function equal(a, b) { return Array.isArray(a) && Array.isArray(b) && a.length === 2 && b.length === 2 && a.every(function (v, i) { return Number.isFinite(v) && Math.abs(v - b[i]) <= 0.000001; }); }
    function end(token) {
        if (!token || token !== active) return { restored: false, reason: 'not-owned' };
        try {
            if (!equal(read(token.object), token.written)) throw new Error('Game changed the look field during rotate dispatch; no stale restore');
            write(token.object, token.before);
            if (!equal(read(token.object), token.before)) throw new Error('Look delta restoration readback failed');
            token.restored = true;
            return { restored: true, before: token.before, temporary: token.written };
        } finally { active = null; }
    }
    function begin(object, delta) {
        if (active) throw new Error('Nested aim input transaction');
        var before = read(object);
        if (!Array.isArray(delta) || delta.length !== 2 || !delta.every(Number.isFinite) || !equal(before, before)) throw new Error('Invalid look delta');
        var token = active = { object: object, before: before.slice(), written: before.map(function (v, i) { return Math.fround(v + delta[i]); }), restored: false };
        try {
            write(object, token.written);
            if (!equal(read(object), token.written)) throw new Error('Temporary look delta write readback failed');
            return token;
        } catch (e) {
            // Two scalar native setters can fail between x and y. Only roll back
            // components still equal to the incoming or our just-written value;
            // never overwrite a foreign/game value after losing ownership.
            try {
                var current = read(object);
                if (!equal(current, token.before) && Array.isArray(current) && current.length === 2 && current.every(function (v, i) {
                    return Number.isFinite(v) && (Math.abs(v - token.before[i]) <= 0.000001 || Math.abs(v - token.written[i]) <= 0.000001);
                })) {
                    write(object, token.before);
                    if (!equal(read(object), token.before)) throw new Error('Partial look delta rollback readback failed');
                    token.restored = true;
                }
            } catch (restoreError) { e = new Error(String(e) + '; rollback: ' + String(restoreError)); }
            finally { active = null; }
            throw e;
        }
    }
    return { begin: begin, end: end, hasActive: function () { return !!active; } };
});


/* Soft aim adapter, revision 32.
 * Uses the game's normal mobile-look dispatch. No fire/key API, camera writes, animation writes,
 * collider changes, hidden targets or network calls. BONES and FPS remain separate.
 * Adds a bounded delta to the actual client action key only while its original OnUpdate consumes it.
 * Observes consumed yaw/pitch and camera feedback without automatic shutdown; ON/OFF is user-owned.
 */
(function () {
    'use strict';
    var R = globalThis.__fridmanRigCore, H = globalThis.__fridmanAimMath, makeTransaction = globalThis.__fridmanAimTransaction;
    if (!R || !H || !makeTransaction || globalThis.__fridmanSoftAim) throw new Error('Soft aim dependencies/identity');
    var M = R.method, C = R.call, Z = ptr(0), A = {}, E = {}, F = {}, lib = Process.getModuleByName('libil2cpp.so');
    var previous = R.onFrame, optionModel = globalThis.__fridmanAimSettings.create((globalThis.__fridmanAimBoot32 || {}).settings), opts = optionModel.values;
    var UI_NAME = 'FridMan.SoftAim.Toggle.v1';
    var boot = globalThis.__fridmanAimBoot32;
    var initialDesired = boot && typeof boot.aimDesired === 'boolean' ? boot.aimDesired : true;
    var fastGetters = {}; // Each direct getter is compared to runtime_invoke before first use.
    var S = globalThis.__fridmanSoftAim = {
        revision: 'aim32', settings: optionModel, pendingSettingsAudits: 0, ready: false, desired: initialDesired, enabled: false, phase: 'initializing', errors: [],
        now: 0, frame: -1, fps: { at: null, frame: null, measured: null, sampledAt: null }, initAt: null, input: 0, actors: [], scan: null, nextScan: 0, snapshots: {}, target: null,
        inputBinding: { generation: 0, instanceId: null, contextId: 0, refreshRequested: true, nextRetryAt: 0, attempts: 0, lastBoundAt: null, lastReason: null },
        localId: 0, controlAt: 0, cooldownUntil: 0, nextReport: 0, nextSelection: 0, scanCursor: 0,
        ui: null, buttonPresses: 0, uiSelfTested: false, responseValidated: false, responseChecks: 0, matchedResponses: 0, cameraConfirmations: 0, calibration: { done: true, gains: [1, -1], mode: 'verified-native-consumer-coefficients' },
        metrics: { evaluations: 0, eligible: 0, blocked: 0, hidden: 0, friendly: 0, dead: 0, invalidGeometry: 0, headApplied: 0, missingHead: 0, headBindingSkips: 0, headGetterFallbacks: 0, behindApplied: 0, selectionDecisions: 0, rearSelections: 0, rearInputAudits: 0, selectionAudits: 0, manualPauses: 0, lockPauses: 0,
            applied: 0, restored: 0, pulses: 0, maxWorldStep: 0, maxInputStep: 0, maxInputMs: 0, maxServiceMs: 0, recentServiceMaxMs: 0, recentInputMaxMs: 0, inputWorkMs: 0,
            discoveries: 0, maxDiscoveryMs: 0, effects: 0, audit: [], effectAudit: [] },
        requestEnabled: function (value) {
            this.desired = !!value; this.enabled = this.desired; this.phase = this.ready ? (this.desired ? 'ready' : 'off') : 'initializing';
            this.target = null; this.effectPending = null; this.lastActuationAt = this.now; this.paintDirty = true;
            if (!this.desired) this.cooldownUntil = this.now;
            if (this.desired && this.inputBinding) { this.inputBinding.refreshRequested = true; this.inputBinding.nextRetryAt = 0; }
            return this.desired;
        },
        dispose: function () { this.requestEnabled(false); }
    };
    function log(event, data) { R.log('AIM_' + event, data); }
    S.applySettings = function (patch, provenance) {
        var before = S.settings.snapshot(), result = S.settings.apply(patch);
        if (!result.ok) return result; // A malformed draft never changes values or the ON/OFF switch.
        if (result.changed) {
            S.target = null; S.snapshots = {}; S.effectPending = null; S.nextSelection = 0; S.lastActuationAt = S.now;
            S.pendingSettingsAudits = 8;
            log('SETTINGS_CHANGED', { before: before, values: result.values, settingsRevision: result.revision, provenance: provenance || 'api', desired: S.desired, enabled: S.enabled });
        }
        return result;
    };
    function bind(k, name, ret, args) { E[k] = new NativeFunction(lib.getExportByName('il2cpp_' + name), ret, args, { scheduling: 'exclusive' }); }
    function cs(p) { return R.ok(p) ? p.readUtf8String() : ''; }
    function xyz(p) { var v = [p.readFloat(), p.add(4).readFloat(), p.add(8).readFloat()]; if (!H.vec(v, 3)) throw new Error('Invalid vector'); return v; }
    function vec2(x, y) { var p = Memory.alloc(8); p.writeFloat(x); p.add(4).writeFloat(y); return p; }
    function position(tr) { return R.position ? R.position(tr) : xyz(C(A.position, tr, null, 'value')); }
    function releaseActor(a) { if (a) [a.vo, a.vpc, a.bone, a.headNode, a.vis, a.go].forEach(R.free); }
    function clearActors() { S.target = null; S.actors.forEach(releaseActor); S.actors = []; S.snapshots = {}; if (S.scan) { S.scan.fresh.forEach(releaseActor); R.free(S.scan.handle); S.scan = null; } }
    function noteIssue(error, stage) {
        // A transient frame/observation problem never takes ownership of the user's switch.
        var message = String(error.stack || error), now = Date.now();
        S.metrics.issues = (S.metrics.issues || 0) + 1; S.errors.push(message); if (S.errors.length > 8) S.errors.shift();
        S.lastIssue = { stage: stage || 'frame', message: message, at: S.now };
        S.phase = S.ready ? (S.desired ? 'ready' : 'off') : 'initializing';
        if (stage !== 'feedback') { S.target = null; S.effectPending = null; S.nextSelection = 0; S.nextScan = 0; S.lastActuationAt = S.now; }
        if (!S.lastIssueLog || now - S.lastIssueLog >= 12000) {
            S.lastIssueLog = now; log('FRAME_ISSUE', { stage: stage || 'frame', issue: message, desired: S.desired, enabled: S.enabled, switchUnchanged: true, hookKept: !!S.inputHook });
        }
    }
    function field(type, name, expected) {
        var k = R.klass(type), f = null, depth = 0, literal = Memory.allocUtf8String(name);
        while (R.ok(k) && depth++ < 48) { f = E.field(k, literal); if (R.ok(f)) break; k = E.parent(k); }
        if (!R.ok(f) || (E.fieldFlags(f) & 16) || cs(E.typeName(E.fieldType(f))) !== expected) throw new Error('Field signature: ' + type + '.' + name);
        return { info: f, out: Memory.alloc(64), type: expected };
    }
    function staticField(type, name, expected) {
        var f = E.field(R.klass(type), Memory.allocUtf8String(name));
        if (!R.ok(f) || !(E.fieldFlags(f) & 16) || cs(E.typeName(E.fieldType(f))) !== expected) throw new Error('Static field signature: ' + type + '.' + name);
        return { info: f, out: Memory.alloc(8) };
    }
    function read(obj, f) { E.fieldGet(obj, f.info, f.out); return f.out; } // IL2CPP: object, FieldInfo, destination.
    function read2(obj, f) { var p = read(obj, f); return [p.readFloat(), p.add(4).readFloat()]; }
    function readKey(obj) { return [read(obj, F.keyX).readFloat(), read(obj, F.keyY).readFloat()]; }
    function writeKey(obj, value) { F.writeScalar.writeFloat(value[0]); E.fieldSet(obj, F.keyX.info, F.writeScalar); F.writeScalar.writeFloat(value[1]); E.fieldSet(obj, F.keyY.info, F.writeScalar); }
    function refreshInputBinding(now, reason, contextId) {
        var b = S.inputBinding, old = R.get(S.input), oldAlive = R.alive(old), oldHandle = S.input;
        b.attempts++; b.nextRetryAt = now + 1; b.lastReason = reason;
        var inputs = C(A.find, null, [R.type('T3Game.ECSInput'), R.bool(false)]), h = R.hold(inputs);
        try {
            var count = R.arrayLen(inputs), candidate = count === 1 ? R.arrayAt(inputs, 0) : null;
            if (count !== 1 || !R.alive(candidate)) {
                b.refreshRequested = true; b.lastCandidateCount = count;
                if (!b.lastWaitingLog || now - b.lastWaitingLog >= 12) {
                    b.lastWaitingLog = now; log('INPUT_WAITING', { reason: reason, activeCandidates: count, previousAlive: oldAlive, desiredUnchanged: S.desired, enabledUnchanged: S.enabled });
                }
                return false;
            }
            if (oldAlive && old.equals(candidate)) {
                b.contextId = contextId || 0; b.refreshRequested = false; b.lastCandidateCount = count; b.lastCheckedAt = now; return true;
            }
            var instanceId = R.id(candidate), lease = R.hold(candidate);
            // Acquire/validate the NEW managed reference before releasing the old scene lease.
            S.input = lease; b.generation++; b.instanceId = instanceId; b.contextId = contextId || 0;
            b.refreshRequested = false; b.lastCandidateCount = count; b.lastCheckedAt = now; b.lastBoundAt = now;
            S.lastActuationAt = now; S.lastConsumerFrame = -1; S.target = null; S.effectPending = null;
            S.pendingSettingsAudits = Math.max(S.pendingSettingsAudits || 0, 8);
            R.free(oldHandle);
            log('INPUT_BOUND', { generation: b.generation, instanceId: instanceId, contextId: b.contextId, reason: reason,
                previousAlive: oldAlive, oldLeaseReleasedAfterNewHeld: true, desiredUnchanged: S.desired, enabledUnchanged: S.enabled });
            return true;
        } finally { R.free(h); }
    }
    function serviceInputBinding(now, contextId) {
        if (!S.desired || !S.enabled) return false;
        var b = S.inputBinding, alive = R.alive(R.get(S.input)), contextChanged = contextId !== b.contextId;
        if (alive && !b.refreshRequested && !contextChanged) return true;
        b.refreshRequested = true;
        if (now < b.nextRetryAt) return false;
        return refreshInputBinding(now, !alive ? 'destroyed-or-missing-input' : (contextChanged ? 'control-context-changed' : 'requested-refresh'), contextId);
    }
    function get(key, self, kind) {
        kind = kind || 'ref'; var m = A[key], cached = fastGetters[key];
        if (!cached) {
            var flags = E.methodFlags(m, Memory.alloc(4).writeU32(0)), isStatic = !!(flags & 16), address = m.readPointer(), range = Process.findRangeByAddress(address);
            if (!range || range.protection.indexOf('x') < 0) throw new Error('Non-executable getter ' + key);
            var ret = kind === 'bool' ? 'bool' : (kind === 'int' ? 'int' : (kind === 'u16' ? 'uint16' : 'pointer'));
            var fn = new NativeFunction(address, ret, isStatic ? ['pointer'] : ['pointer', 'pointer'], { scheduling: 'exclusive' });
            var expected = kind === 'u16' ? C(m, self, null, 'value').readU16() : C(m, self, null, kind);
            var actual = isStatic ? fn(m) : fn(self, m);
            if (kind === 'bool') { if (actual !== 0 && actual !== 1 && actual !== false && actual !== true) throw new Error('Invalid native bool representation ' + key); actual = !!actual; }
            if (kind === 'ref') { if (R.ok(actual) !== R.ok(expected) || (R.ok(actual) && !actual.equals(expected))) throw new Error('Getter reference ABI ' + key); }
            else if (actual !== expected) throw new Error('Getter scalar ABI ' + key);
            cached = fastGetters[key] = { fn: fn, isStatic: isStatic, kind: kind, method: m };
            log('GETTER_ABI', { key: key, kind: kind, matchedRuntimeInvoke: true });
        }
        if (cached.kind !== kind) throw new Error('Getter kind changed ' + key);
        var value = cached.isStatic ? cached.fn(cached.method) : cached.fn(self, cached.method);
        if (kind === 'bool') { if (value !== 0 && value !== 1 && value !== false && value !== true) throw new Error('Invalid cached bool representation ' + key); return !!value; }
        return kind === 'ref' ? (R.ok(value) ? value : null) : value;
    }
    function resolveActionKey() {
        var k = R.klass('T3Game.ActorClient'), matches = [], depth = 0;
        while (R.ok(k) && depth++ < 12) {
            var it = Memory.alloc(8).writePointer(Z), m;
            while (R.ok(m = E.methods(k, it))) {
                if (E.paramCount(m) !== 1 || cs(E.typeName(E.paramType(m, 0))) !== 'System.Int32' || cs(E.typeName(E.returnType(m))) !== 'Overwatch.ActionKey' || (E.methodFlags(m, Memory.alloc(4)) & 16)) continue;
                if (!/^Get/.test(cs(E.methodName(m)))) continue;
                if (!matches.some(function (p) { return p.equals(m); })) matches.push(m);
            }
            k = E.parent(k);
        }
        if (matches.length !== 1) throw new Error('Ambiguous exact client action-key getter: ' + matches.length);
        log('CONSUMER_KEY_API', { name: cs(E.methodName(matches[0])), params: ['System.Int32'], ret: 'Overwatch.ActionKey', uniqueMatch: true }); return matches[0];
    }

    var transaction;
    function initApi() {
        bind('field', 'class_get_field_from_name', 'pointer', ['pointer', 'pointer']);
        bind('fieldGet', 'field_get_value', 'void', ['pointer', 'pointer', 'pointer']);
        bind('fieldSet', 'field_set_value', 'void', ['pointer', 'pointer', 'pointer']);
        bind('staticGet', 'field_static_get_value', 'void', ['pointer', 'pointer']);
        bind('fieldType', 'field_get_type', 'pointer', ['pointer']); bind('typeName', 'type_get_name', 'pointer', ['pointer']); bind('fieldFlags', 'field_get_flags', 'uint', ['pointer']);
        bind('parent', 'class_get_parent', 'pointer', ['pointer']); bind('methods', 'class_get_methods', 'pointer', ['pointer', 'pointer']); bind('methodName', 'method_get_name', 'pointer', ['pointer']); bind('paramCount', 'method_get_param_count', 'uint', ['pointer']); bind('paramType', 'method_get_param', 'pointer', ['pointer', 'uint']); bind('returnType', 'method_get_return_type', 'pointer', ['pointer']); bind('methodFlags', 'method_get_flags', 'uint', ['pointer', 'pointer']);
        var O = 'UnityEngine.Object', GO = 'UnityEngine.GameObject', TR = 'UnityEngine.Transform', EN = 'T3Game.Entity', VO = 'T3Game.VisualObject', VC = 'T3Game.VisualComponent', INPUT = 'T3Game.ECSInput';
        A.find = M(O, 'FindObjectsOfType', ['System.Type', 'System.Boolean'], O + '[]');
        A.go = M('UnityEngine.Component', 'get_gameObject', [], GO); A.tr = M(GO, 'get_transform', [], TR);
        A.comp = M(GO, 'GetComponent', ['System.Type'], 'UnityEngine.Component');
        A.children = M(GO, 'GetComponentsInChildren', ['System.Type', 'System.Boolean'], 'UnityEngine.Component[]', true);
        A.active = M(GO, 'get_activeInHierarchy', [], 'System.Boolean');
        A.bones = M('UnityEngine.SkinnedMeshRenderer', 'get_bones', [], TR + '[]');
        A.position = M(TR, 'get_position', [], 'UnityEngine.Vector3'); A.euler = M(TR, 'get_eulerAngles', [], 'UnityEngine.Vector3');
        A.camera = M('T3Game.ECSRuntime', 'get_curCamera', [], 'UnityEngine.Camera');
        A.control = M('T3Game.ECSRuntime', 'get_controlTarget', [], 'DOE.Unity.VisualObject<T3Game.Context,T3Game.Entity>');
        A.view = M('T3Game.ECSRuntime', 'get_viewTarget', [], 'DOE.Unity.VisualObject<T3Game.Context,T3Game.Entity>');
        A.stop = M('T3Game.ECSRuntime', 'get_IsStop', [], 'System.Boolean');
        A.selecting = M('T3Game.ECSRuntime', 'get_selectingHeros', [], 'System.Boolean');
        A.focus = M('UnityEngine.Application', 'get_isFocused', [], 'System.Boolean', true);
        A.cameraEnabled = M('UnityEngine.Camera', 'get_enabled', [], 'System.Boolean');
        A.entity = M(VO, 'GetEntity', [], EN); A.id = M(VO, 'get_entityId', [], 'System.UInt16');
        A.local = M(VO, 'get_isLocalPlayer', [], 'System.Boolean'); A.enemy = M(VO, 'get_isEnemy', [], 'System.Boolean');
        A.dead = M(EN, 'get_isDead', [], 'System.Boolean'); A.healthDead = M(EN, 'get_isHealthDead', [], 'System.Boolean');
        A.aim = M(EN, 'get_aim', [], 'T3Game.AimComponent'); A.hasAim = M(EN, 'get_hasAim', [], 'System.Boolean');
        A.vis = M(VC, 'get_visualVisible', [], 'T3Game.VisualVisible'); A.pointNode = M(VC, 'get_visualPointNode', [], 'T3Game.VisualPointNode');
        A.visible = M('T3Game.VisualVisible', 'get_IsVisible', [], 'System.Boolean'); A.blocked = M('T3Game.VisualVisible', 'get_IsBlocked', [], 'System.Boolean');
        A.pointBlocked = M('T3Game.VisualVisible', 'IsBlockedInView', ['UnityEngine.Vector3', 'UnityEngine.Vector3', 'System.Int32', 'UnityEngine.RaycastHit&'], 'System.Boolean');
        A.inputEnabled = M(INPUT, 'get_IsInputEnable', [], 'System.Boolean'); A.rotationLocked = M(INPUT, 'get_rotationLocked', [], 'System.Boolean'); A.lock = M(INPUT, 'get_LockInput', [], 'System.Int32');
        A.touched = M('T3Game.RightTouch', 'get_isTouch', [], 'System.Boolean');
        A.consumer = M('T3Game.RotateActionClient', 'OnUpdate', [], 'System.Void'); A.actionKey = resolveActionKey();
        A.modeOverride = M('.InputModeManager', 'GetRotateKeyValue', ['UnityEngine.Vector2&'], 'System.Boolean');
        A.now = M('UnityEngine.Time', 'get_realtimeSinceStartupAsDouble', [], 'System.Double'); A.frame = M('UnityEngine.Time', 'get_frameCount', [], 'System.Int32');
        A.activeScene = M('UnityEngine.SceneManagement.SceneManager', 'GetActiveScene', [], 'UnityEngine.SceneManagement.Scene'); A.sceneName = M('UnityEngine.SceneManagement.Scene', 'get_name', [], 'System.String');
        F.look = field(INPUT, 'm_LookAngle', 'UnityEngine.Vector2'); F.gyro = field(INPUT, 'm_LookAngleGyro', 'UnityEngine.Vector2');
        F.right = field(INPUT, 'rightTouch', 'T3Game.RightTouch'); F.inputRotate = field(INPUT, '<InputRotate>k__BackingField', 'UnityEngine.Vector2');
        F.aim = field('T3Game.AimComponent', 'direct', 'PhysX.Sharp.Math.Vector3');
        F.chest = field('T3Game.VisualPointNode', 'ChestNode', GO); // Read-only comparison in bounded audits, NEVER a target.
        F.head = null; A.headPoint = null;
        try { F.head = field('T3Game.VisualPointNode', 'BipHeadNode', TR); }
        catch (headFieldError) { log('HEAD_FIELD_UNAVAILABLE', { reason: String(headFieldError), fallback: 'actual-skinned-head-only', switchUnchanged: true }); }
        if (F.head) A.headPoint = M('T3Game.VisualPointNode', 'get_BipHeadNodePos', [], 'UnityEngine.Vector3', true);
        log('HEAD_API_READY', { headField: F.head ? 'BipHeadNode' : null, fieldType: F.head ? TR : null,
            positionGetter: A.headPoint ? 'get_BipHeadNodePos' : null, runtimeInvokeValueType: true,
            fallback: 'actual-skinned-head-only', noBodyFallback: true, noGuessedHeight: true });
        F.mask = field('T3Game.VisualVisible', 'm_layerMaskInt', 'System.Int32');
        F.owner = field('T3Game.RotateActionClient', 'actorClient', 'T3Game.ActorClient');
        F.ownerVisual = field('T3Game.ActorClient', 'visualObject', 'DOE.Unity.VisualObject<T3Game.Context,T3Game.Entity>');
        F.controller = field('T3Game.RotateActionClient', 'CameraController', 'T3Game.CameraController');
        F.controllerCamera = field('T3Game.CameraController', 'MainCamera', 'UnityEngine.Camera');
        F.controllerId = field('T3Game.CameraController', '<CurEntityId>k__BackingField', 'System.UInt16');
        F.actionIndex = field('T3Game.RotateActionClient', 'actionIndex', 'System.Int32');
        F.actionName = field('T3Game.RotateActionClient', 'actionFieldName', 'System.String');
        F.assisted = field('T3Game.RotateActionClient', 'AssistedAimController', 'T3Game.AssistedAimController');
        F.coeff = field('T3Game.AssistedAimController', '<AssAimSCoef>k__BackingField', 'UnityEngine.Vector2');
        F.angleX = field('T3Game.RotateActionClient', 'm_X', 'System.Single'); F.angleY = field('T3Game.RotateActionClient', 'm_Y', 'System.Single');
        F.keyX = field('Overwatch.ActionKey', 'x', 'System.Single'); F.keyY = field('Overwatch.ActionKey', 'y', 'System.Single'); F.keyState = field('Overwatch.ActionKey', 'keyState', 'System.Boolean');
        F.writeScalar = Memory.alloc(4); F.hit = Memory.alloc(128);
        F.modeInstance = staticField('.InputModeManager', 'Instance', 'InputModeManager'); F.modeOut = Memory.alloc(8);
        transaction = makeTransaction(readKey, writeKey);
        // This component belongs to a scene/player lifetime, not the whole injection lifetime.
        refreshInputBinding(S.now, 'initialization', 0);
        log('API_READY', { revision: S.revision, targetPointMode: 'head', noBodyFallback: true, inputSingleton: true, nativeFieldOrder: 'object,field,value', selectionMode: 'nearest-360-no-range', distanceOrigin: 'local-player-root', coneLimit: null, distanceLimit: null, rendererFrustumGate: false, settingsUpperLimits: false, maximumSpeedDegreesPerSecond: opts.speed,
            maxSelectionAgeSeconds: opts.maxAge, axisModel: 'symmetric-native-key', speedModel: 'response-and-angular-rate', inputVectorCap: null, source: 'original RotateActionClient.OnUpdate consumes an owned rotate ActionKey', noFire: true, noCameraWrites: true, noThroughWalls: true });
    }
    function initUi() {
        var GO = 'UnityEngine.GameObject', T = 'UnityEngine.Transform', RECT = 'UnityEngine.RectTransform', TEXT = 'UnityEngine.UI.Text', IMAGE = 'UnityEngine.UI.Image';
        A.findGo = M(GO, 'Find', ['System.String'], GO); A.createGo = M(GO, '.ctor', ['System.String'], 'System.Void'); A.add = M(GO, 'AddComponent', ['System.Type'], 'UnityEngine.Component');
        A.destroy = M('UnityEngine.Object', 'Destroy', ['UnityEngine.Object'], 'System.Void'); A.activeSet = M(GO, 'SetActive', ['System.Boolean'], 'System.Void');
        A.parentSet = M(T, 'SetParent', [T, 'System.Boolean'], 'System.Void');
        A.anchorMin = M(RECT, 'set_anchorMin', ['UnityEngine.Vector2'], 'System.Void'); A.anchorMax = M(RECT, 'set_anchorMax', ['UnityEngine.Vector2'], 'System.Void');
        A.pivot = M(RECT, 'set_pivot', ['UnityEngine.Vector2'], 'System.Void'); A.anchored = M(RECT, 'set_anchoredPosition', ['UnityEngine.Vector2'], 'System.Void'); A.size = M(RECT, 'set_sizeDelta', ['UnityEngine.Vector2'], 'System.Void');
        A.anchoredRead = M(RECT, 'get_anchoredPosition', [], 'UnityEngine.Vector2'); A.sizeRead = M(RECT, 'get_sizeDelta', [], 'UnityEngine.Vector2');
        A.imageColor = M(IMAGE, 'set_color', ['UnityEngine.Color'], 'System.Void'); A.imageRay = M(IMAGE, 'set_raycastTarget', ['System.Boolean'], 'System.Void');
        A.font = M(TEXT, 'get_font', [], 'UnityEngine.Font'); A.fontSet = M(TEXT, 'set_font', ['UnityEngine.Font'], 'System.Void');
        A.fontSize = M(TEXT, 'set_fontSize', ['System.Int32'], 'System.Void'); A.alignment = M(TEXT, 'set_alignment', ['UnityEngine.TextAnchor'], 'System.Void');
        A.textColor = M(TEXT, 'set_color', ['UnityEngine.Color'], 'System.Void'); A.textRay = M(TEXT, 'set_raycastTarget', ['System.Boolean'], 'System.Void'); A.caption = M(TEXT, 'set_text', ['System.String'], 'System.Void');
        A.press = M('UnityEngine.UI.Button', 'Press', [], 'System.Void');
        A.fps = M('UnityEngine.Application', 'get_targetFrameRate', [], 'System.Int32');
        var base = C(A.findGo, null, [R.string('FridMan.FPS.Cap')]), fontGo = C(A.findGo, null, [R.string('FridMan.Bones.Label')]);
        if (!R.alive(base) || !R.alive(fontGo)) throw new Error('Preserved FPS/BONES UI not ready');
        var font = C(A.font, C(A.comp, fontGo, [R.type(TEXT)])); if (!R.alive(font)) throw new Error('Preserved font unavailable');
        var old = C(A.findGo, null, [R.string(UI_NAME)]); if (R.alive(old)) C(A.destroy, null, [old]);
        function add(go, type) { return C(A.add, go, [R.type(type)]); }
        function create(name) { var go = R.create(GO); C(A.createGo, go, [R.string(name)]); add(go, RECT); return go; }
        function layout(tr, x, y) {
            C(A.anchorMin, tr, [vec2(0, 1)]); C(A.anchorMax, tr, [vec2(0, 1)]); C(A.pivot, tr, [vec2(0, 1)]); C(A.anchored, tr, [vec2(x, y)]); C(A.size, tr, [vec2(250, 88)]);
        }
        var go = create(UI_NAME), gh = R.hold(go); C(A.activeSet, go, [R.bool(false)]);
        var tr = C(A.tr, go); C(A.parentSet, tr, [C(A.tr, base), R.bool(false)]); layout(tr, 24, -228);
        var image = add(go, IMAGE); C(A.imageColor, image, [R.color(0.16, 0.11, 0.33, 0.96)]); C(A.imageRay, image, [R.bool(true)]);
        var button = add(go, 'UnityEngine.UI.Button'), labelGo = create('FridMan.SoftAim.Label.v1'), ltr = C(A.tr, labelGo);
        C(A.parentSet, ltr, [tr, R.bool(false)]); layout(ltr, 0, 0);
        var text = add(labelGo, TEXT); C(A.fontSet, text, [font]); C(A.fontSize, text, [R.i32(30)]); C(A.alignment, text, [R.i32(4)]);
        C(A.textColor, text, [R.color(0.88, 0.8, 1, 1)]); C(A.textRay, text, [R.bool(false)]);
        S.ui = { go: gh, button: R.hold(button), text: R.hold(text), caption: null };
        S.handleButton = function (button, selfTest) {
            if (!S.ui || !button.equals(R.get(S.ui.button))) return false;
            S.buttonPresses++; if (!selfTest) S.nativePresses = (S.nativePresses || 0) + 1;
            S.requestEnabled(!S.desired); paint(); log('TOGGLE', { desired: S.desired, enabled: S.enabled, presses: S.buttonPresses, selfTest: !!selfTest, nativePresses: S.nativePresses || 0, applied: S.metrics.applied, restored: S.metrics.restored, at: S.now, frame: S.frame }); return true;
        };
        S.buttonHook = Interceptor.attach(A.press.readPointer(), { onEnter: function (args) { S.handleButton(args[0], false); } });
        C(A.activeSet, go, [R.bool(true)]); paint();
        var p = C(A.anchoredRead, tr, null, 'value'), size = C(A.sizeRead, tr, null, 'value');
        log('BUTTON_READY', { position: [p.readFloat(), p.add(4).readFloat()], size: [size.readFloat(), size.add(4).readFloat()], independentOfBonesAndFps: true });
    }
    function paint() {
        if (!S.ui || !R.alive(R.get(S.ui.text))) return;
        var caption = S.desired ? 'AIM ON' : 'AIM OFF'; S.paintDirty = false;
        if (caption !== S.ui.caption) { C(A.caption, R.get(S.ui.text), [R.string(caption)]); S.ui.caption = caption; }
    }
    function uiSelfTest() {
        var bones = globalThis.__fridmanRigView, before = { desired: S.desired, bones: bones.desired, fps: C(A.fps, null, null, 'int') }, presses = S.buttonPresses;
        // A runtime_invoke from inside another Interceptor callback may suppress nested hooks.
        // Exercise the exact scoped handler instead; normal Button.Press still routes into it.
        S.handleButton(R.get(S.ui.button), true);
        if (S.desired === before.desired) throw new Error('Own AIM button handler did not toggle');
        S.handleButton(R.get(S.ui.button), true);
        if (S.desired !== before.desired || bones.desired !== before.bones || C(A.fps, null, null, 'int') !== before.fps || S.buttonPresses !== presses + 2) throw new Error('Aim toggle independence self-test');
        S.uiSelfTested = true; log('BUTTON_SELFTEST', { ownScopedHandlerTwice: true, nativePressNotSynthesized: true, restoredOriginalAimState: S.desired, bonesUnchanged: true, fpsUnchanged: true, physicalPressObserved: false });
    }
    function context(now) {
        var control = get('control'), view = get('view');
        if (!R.alive(control) || !R.alive(view) || !get('local', control, 'bool')) return null;
        var id = get('id', control, 'u16');
        if (!id || id !== get('id', view, 'u16') || get('stop', null, 'bool') || get('selecting', null, 'bool') || (A.focus && !get('focus', null, 'bool'))) return null;
        var entity = get('entity', control); if (!R.ok(entity)) return null;
        var h = R.hold(entity);
        try { if (get('dead', entity, 'bool') || get('healthDead', entity, 'bool')) return null; }
        finally { R.free(h); }
        var camera = get('camera'); if (!R.alive(camera) || !get('cameraEnabled', camera, 'bool')) return null;
        var tr = C(A.tr, C(A.go, camera)); if (!R.alive(tr)) return null;
        var playerGo = C(A.go, control); if (!R.alive(playerGo)) return null;
        var playerTr = C(A.tr, playerGo); if (!R.alive(playerTr)) return null;
        S.localId = id; S.controlAt = now;
        return { id: id, control: control, camera: camera, tr: tr, position: position(tr), playerPosition: position(playerTr), euler: xyz(C(A.euler, tr, null, 'value')) };
    }
    function aimAngles(control) {
        var en = get('entity', control); if (!R.ok(en)) return null;
        var h = R.hold(en);
        try { if (!C(A.hasAim, en, null, 'bool')) return null; var aim = C(A.aim, en); return R.ok(aim) ? H.angles(xyz(read(aim, F.aim))) : null; }
        finally { R.free(h); }
    }
    function closeToActor(tr, go) {
        if (!R.alive(tr)) return false;
        var a = position(tr), b = position(C(A.tr, go));
        return H.vec(a, 3) && Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 6;
    }
    function isHeadBoneName(name) {
        // Full bone name, not Head_End/helmet/neck/Spine or a guessed height above the root.
        return /^(?:Bip001[ _])?Head$/i.test(name);
    }
    function findHead(vpc, go) {
        var pn = get('pointNode', vpc);
        if (F.head && R.alive(pn)) {
            var h = R.hold(pn), retained = false;
            try {
                var head = read(pn, F.head).readPointer();
                if (closeToActor(head, go)) {
                    var name = R.name(head), lease = R.hold(head);
                    retained = true;
                    return { handle: lease, nodeHandle: h, source: 'VisualPointNode.BipHeadNode', name: name };
                }
            } finally { if (!retained) R.free(h); }
        }
        if (!A.children) return null;
        var renderers = C(A.children, go, [R.type('UnityEngine.SkinnedMeshRenderer'), R.bool(true)]), rh = R.hold(renderers);
        try {
            for (var i = 0; i < R.arrayLen(renderers) && i < 16; i++) {
                var ren = R.arrayAt(renderers, i); if (!R.alive(ren)) continue;
                var bones = C(A.bones, ren), bh = R.hold(bones);
                try { for (var j = 0; j < R.arrayLen(bones) && j < 512; j++) {
                    var bone = R.arrayAt(bones, j); if (!R.alive(bone)) continue; var name = R.name(bone);
                    if (!isHeadBoneName(name) || !closeToActor(bone, go)) continue;
                    return { handle: R.hold(bone), nodeHandle: 0, source: 'actual animation rig head', name: name };
                } } finally { R.free(bh); }
            }
        } finally { R.free(rh); }
        return null; // Never silently return a chest/spine/root/height-offset target.
    }
    function beginScan(now) {
        var arr = C(A.find, null, [R.type('T3Game.VisualPlayerComponent'), R.bool(false)]), h = R.hold(arr), count = R.arrayLen(arr);
        if (count > 256) { R.free(h); throw new Error('Too many live player components; refusing unbounded scan'); }
        S.scan = { handle: h, index: 0, count: count, fresh: [] }; S.nextScan = now + 2; S.metrics.discoveries++;
    }
    function discoveryStep() {
        var scan = S.scan; if (!scan) return;
        var started = Date.now();
        if (scan.index < scan.count) {
            var vpc = R.arrayAt(R.get(scan.handle), scan.index++);
            if (R.alive(vpc)) {
                var go = C(A.go, vpc), vo = C(A.comp, go, [R.type('T3Game.VisualObject')]);
                if (R.alive(vo) && get('active', go, 'bool')) {
                    var id = get('id', vo, 'u16'), vis = get('vis', vpc);
                    if (id && !get('local', vo, 'bool') && get('enemy', vo, 'bool') && R.alive(vis)) {
                        var head = findHead(vpc, go);
                        if (head) scan.fresh.push({ id: id, vo: R.hold(vo), vpc: R.hold(vpc), go: R.hold(go), vis: R.hold(vis), bone: head.handle, headNode: head.nodeHandle, boneName: head.name, pointSource: head.source });
                        else { S.metrics.missingHead++; if (S.metrics.missingHead <= 4) log('HEAD_MISSING', { id: id, bodyFallback: false, switchUnchanged: true }); }
                    }
                }
            }
        }
        S.metrics.maxDiscoveryMs = Math.max(S.metrics.maxDiscoveryMs, Date.now() - started);
        if (scan.index >= scan.count) {
            S.target = null; S.actors.forEach(releaseActor); S.actors = scan.fresh; S.snapshots = {}; R.free(scan.handle); S.scan = null; S.scanCursor = 0;
            if (S.metrics.discoveries <= 2) log('PLAYERS_DISCOVERED', { enemies: S.actors.map(function (a) { return { id: a.id, node: a.boneName, source: a.pointSource }; }), independentOfBonesToggle: true });
        }
    }
    function evaluate(actor, ctx, now) {
        var vo = R.get(actor.vo), go = R.get(actor.go), vis = R.get(actor.vis), bone = R.get(actor.bone), result = { actor: actor, id: actor.id, at: now };
        if (!R.alive(vo) || !R.alive(go) || !R.alive(vis) || !R.alive(bone) || get('id', vo, 'u16') !== actor.id) return null;
        result.active = get('active', go, 'bool'); result.local = get('local', vo, 'bool'); result.enemy = get('enemy', vo, 'bool');
        if (!result.active || result.local || !result.enemy || actor.id === ctx.id) { S.metrics.friendly++; return null; }
        var entity = get('entity', vo); if (!R.ok(entity)) return null; var h = R.hold(entity);
        try { result.dead = get('dead', entity, 'bool'); result.healthDead = get('healthDead', entity, 'bool'); }
        finally { R.free(h); }
        if (result.dead || result.healthDead) { S.metrics.dead++; return null; }
        result.visible = get('visible', vis, 'bool'); result.blocked = get('blocked', vis, 'bool');
        // Renderer/frustum flags may be false behind the camera; only the fresh point ray gates LOS.
        if (!result.visible || result.blocked) S.metrics.hidden++;
        result.actorPosition = position(C(A.tr, go));
        result.playerDistance = Math.hypot.apply(null, result.actorPosition.map(function (v, i) { return v - ctx.playerPosition[i]; }));
        var headNode = R.get(actor.headNode || 0);
        if (actor.headNode) {
            var boundHead = R.alive(headNode) && F.head ? read(headNode, F.head).readPointer() : null;
            if (!R.alive(boundHead) || !boundHead.equals(bone)) { S.nextScan = 0; S.metrics.headBindingSkips++; return null; }
        }
        result.headTransformPosition = position(bone); result.point = result.headTransformPosition;
        result.pointSource = actor.pointSource;
        if (R.alive(headNode) && A.headPoint) {
            try {
                var nativeHead = xyz(C(A.headPoint, headNode, null, 'value'));
                if (Math.hypot.apply(null, nativeHead.map(function (v, i) { return v - result.headTransformPosition[i]; })) >= 6) throw new Error('Native head point detached from its bound head transform');
                result.point = nativeHead; result.pointSource = 'VisualPointNode.BipHeadNodePos';
            } catch (headReadError) {
                S.metrics.headGetterFallbacks++;
                if (S.metrics.headGetterFallbacks <= 2) log('HEAD_GETTER_FALLBACK', { reason: String(headReadError), using: actor.pointSource, bodyFallback: false, switchUnchanged: true });
            }
        }
        result.error = H.error(ctx.position, ctx.euler, result.point);
        if (!result.error || !Number.isFinite(result.playerDistance)) { S.metrics.invalidGeometry++; return null; }
        var mask = read(vis, F.mask).readS32(); if (!mask) return null;
        result.pointBlocked = C(A.pointBlocked, vis, [R.vector(ctx.position[0], ctx.position[1], ctx.position[2]), R.vector(result.point[0], result.point[1], result.point[2]), R.i32(mask), F.hit], 'bool');
        if (result.pointBlocked) { S.metrics.blocked++; return null; }
        // Bounded read-only evidence distinguishes HEAD from the former body anchor.
        result.chestReference = null;
        if (R.alive(headNode) && F.chest && S.metrics.audit && (S.metrics.audit.length < 16 || S.pendingSettingsAudits > 0)) {
            try { var chestGo = read(headNode, F.chest).readPointer(); if (R.alive(chestGo)) result.chestReference = position(C(A.tr, chestGo)); }
            catch (_) { /* Optional comparison cannot suppress a valid head input contribution. */ }
        }
        S.metrics.eligible++; return result;
    }
    function updateSelection(ctx, now) {
        var start = Date.now(), n = Math.min(3, S.actors.length);
        for (var i = 0; i < n; i++) {
            var actor = S.actors[S.scanCursor++ % S.actors.length], result = evaluate(actor, ctx, now); S.metrics.evaluations++;
            S.snapshots[actor.id] = result;
            if (Date.now() - start >= 1) break; // Soft one-millisecond selector budget, no catch-up work.
        }
        var candidates = Object.keys(S.snapshots).map(function (key) {
            var a = S.snapshots[key];
            if (a && H.vec(a.actorPosition, 3)) {
                a.playerDistance = Math.hypot.apply(null, a.actorPosition.map(function (v, i) { return v - ctx.playerPosition[i]; }));
                a.error = H.error(ctx.position, ctx.euler, a.point);
            }
            return a;
        });
        var previousId = S.target ? S.target.id : 0;
        S.target = H.select(candidates, ctx.id, previousId, now, opts);
        var fresh = candidates.filter(function (a) { return a && now >= a.at && now - a.at <= opts.maxAge && H.eligible(a, ctx.id); });
        S.selectionDecision = { at: now, mode: 'nearest-360-no-range', origin: 'local-player-root', localPosition: ctx.playerPosition,
            targetId: S.target ? S.target.id : null, previousId: previousId, angularStickiness: false,
            candidates: fresh.map(function (a) { return { id: a.id, playerDistance: a.playerDistance, yawError: a.error.degrees[0],
                angle: a.error.angle, sampledAt: a.at, rendererVisible: a.visible, rendererBlocked: a.blocked, pointBlocked: a.pointBlocked }; }) };
        if (S.target) {
            S.metrics.selectionDecisions++;
            if (Math.abs(S.target.error.degrees[0]) > 90) S.metrics.rearSelections++;
            if ((S.metrics.selectionAudits < 12 || (Math.abs(S.target.error.degrees[0]) > 90 && !S.rearSelectionLogged)) &&
                (!S.lastSelectionLogAt || now - S.lastSelectionLogAt >= 1)) {
                S.metrics.selectionAudits++; S.lastSelectionLogAt = now;
                if (Math.abs(S.target.error.degrees[0]) > 90) S.rearSelectionLogged = true;
                log('TARGET_SELECTED', S.selectionDecision);
            }
        }
    }
    function manualInput(input) {
        var look = read2(input, F.look), gyro = read2(input, F.gyro), right = read(input, F.right).readPointer();
        var manual = H.manual(look, gyro, R.ok(right) ? get('touched', right, 'bool') : null), modeActive = false;
        if (!manual) {
            E.staticGet(F.modeInstance.info, F.modeInstance.out); var manager = F.modeInstance.out.readPointer();
            // aim24 disassembly proves this getter only reads RotateKeyValue and writes our out vector.
            // It is the native override checked AFTER the ordinary ActionKey, not another key setter.
            modeActive = !R.alive(manager) || C(A.modeOverride, manager, [F.modeOut], 'bool');
            if (modeActive) S.metrics.nativeModePauses = (S.metrics.nativeModePauses || 0) + 1;
        }
        return { look: look, gyro: gyro, nativeModeActive: modeActive, manual: manual || modeActive };
    }
    function consumerAngles(self) { return [read(self, F.angleX).readFloat(), read(self, F.angleY).readFloat()]; }
    function feedbackAngles(self) {
        try { var value = consumerAngles(self); if (H.vec(value, 2)) return value; }
        catch (_) { /* Feedback cannot suppress a valid normal input contribution. */ }
        S.metrics.feedbackSamplesSkipped = (S.metrics.feedbackSamplesSkipped || 0) + 1; return null;
    }
    function ownedConsumer(self, ctx) {
        function reject(reason) { var r = S.metrics.consumerRejections || (S.metrics.consumerRejections = {}); r[reason] = (r[reason] || 0) + 1; return null; }
        var owner = read(self, F.owner).readPointer(); if (!R.ok(owner)) return reject('owner-null');
        var vo = read(owner, F.ownerVisual).readPointer();
        if (!R.alive(vo) || !get('local', vo, 'bool') || get('id', vo, 'u16') !== ctx.id) return reject('owner-or-controller-id');
        var controller = read(self, F.controller).readPointer(); if (!R.ok(controller) || read(controller, F.controllerId).readU16() !== ctx.id) return reject('owner-or-controller-id');
        var cam = read(controller, F.controllerCamera).readPointer();
        if (!R.alive(cam) || R.id(cam) !== R.id(ctx.camera)) return reject('not-current-camera');
        var name = R.text(read(self, F.actionName).readPointer()); if (name !== 'rotate') return reject('not-rotate-action');
        var key = C(A.actionKey, owner, [R.i32(read(self, F.actionIndex).readS32())]);
        if (!R.ok(key) || !read(key, F.keyState).readU8()) return reject('inactive-action-key');
        var assisted = read(self, F.assisted).readPointer(); if (!R.ok(assisted)) return reject('no-native-input-coefficients');
        var coeff = read2(assisted, F.coeff);
        if (!H.vec(coeff, 2) || coeff.some(function (v) { return Math.abs(v) < 0.000001; })) return reject('zero-or-invalid-input-coefficients');
        if (!S.ownerConfirmed) { S.ownerConfirmed = true; log('CONSUMER_OWNER', { localId: ctx.id, actionName: name, nativeSensitivity: coeff, currentCameraMatched: true }); }
        return { owner: owner, key: key, gains: [coeff[0], -coeff[1]], actionName: name };
    }
    function installInputHook() {
        if (S.inputHook) return;
        function skip(reason) { var counts = S.metrics.inputSkips || (S.metrics.inputSkips = {}); counts[reason] = (counts[reason] || 0) + 1; S.metrics.lastInputSkip = reason; }
        var addr = A.consumer.readPointer(), range = Process.findRangeByAddress(addr);
        if (!range || range.protection.indexOf('x') < 0) throw new Error('Client rotate consumer is not executable');
        S.inputHook = Interceptor.attach(addr, {
            onEnter: function (args) {
                this.aimToken = null; this.keyLease = 0; this.aimAudit = null; this.aimStarted = 0;
                S.metrics.consumerEntries = (S.metrics.consumerEntries || 0) + 1;
                if (!S.ready || !S.desired || !S.enabled) { skip('off-or-not-ready'); return; }
                if (!S.target && !S.effectPending) { skip('no-selected-target'); return; }
                var started = Date.now(); this.aimStarted = started;
                try {
                    var now = C(A.now, null, null, 'double'), frame = C(A.frame, null, null, 'int');
                    if (S.lastConsumerFrame === frame) { skip('same-frame'); return; }
                    var input = R.get(S.input);
                    if (!R.alive(input)) { S.inputBinding.refreshRequested = true; S.lastActuationAt = now; skip('destroyed-or-missing-input'); return; }
                    var m = manualInput(input);
                    if (m.manual) { S.metrics.manualPauses++; S.cooldownUntil = now + 0.18; S.lastActuationAt = now; if (S.effectPending) S.effectPending.interrupted = true; skip('manual-look-or-native-override'); return; }
                    if (!S.target) { skip('no-selected-target'); return; }
                    if (now < S.cooldownUntil) { skip('manual-handoff'); return; }
                    if (now - S.target.at > opts.maxAge || now < S.target.at) { skip('target-age'); return; }
                    var inputEnabled = get('inputEnabled', input, 'bool');
                    if (!inputEnabled || get('rotationLocked', input, 'bool') || get('lock', input, 'int') !== 0) { if (!inputEnabled && S.inputBinding) S.inputBinding.refreshRequested = true; S.metrics.lockPauses++; S.lastActuationAt = now; skip('game-input-locked'); return; }
                    var ctx = context(now); if (!ctx) { S.target = null; skip('playable-context-unavailable'); return; }
                    var owned = ownedConsumer(args[0], ctx); if (!owned) { skip('consumer-not-current-local-owner'); return; }
                    var originalKey = readKey(owned.key);
                    if (Math.hypot(originalKey[0], originalKey[1]) > 0.0001) { S.metrics.manualPauses++; S.cooldownUntil = now + 0.18; S.lastActuationAt = now; if (S.effectPending) S.effectPending.interrupted = true; skip('native-key-nonzero'); return; }
                    var valid = evaluate(S.target.actor, ctx, now);
                    if (!H.eligible(valid, ctx.id)) { S.target = null; skip('target-no-longer-eligible'); return; }
                    var dt = S.lastActuationAt ? now - S.lastActuationAt : 1 / 60; S.lastActuationAt = now; S.lastConsumerFrame = frame;
                    var world = H.step(valid.error.degrees, dt, opts);
                    var values = H.inputFor(world, owned.gains); if (!values || Math.hypot(world[0], world[1]) === 0) { skip('zero-dt-or-deadzone-step'); return; }
                    // Identical axis transform: desired angular step / signed native sensitivity.
                    // The selected world-space rate is not secretly clipped by a fixed key-vector magnitude.
                    world = values.map(function (v, i) { return v * owned.gains[i]; });
                    this.keyLease = R.hold(owned.key); this.self = args[0]; this.anglesBefore = feedbackAngles(this.self);
                    this.aimToken = transaction.begin(owned.key, values);
                    this.aimAudit = { at: now, dt: dt, frame: frame, axisModel: 'symmetric-native-key', targetId: valid.id, localId: ctx.id, visible: valid.visible, blocked: valid.blocked, pointBlocked: valid.pointBlocked,
                        selectionMode: 'nearest-360-no-range', targetDistance: valid.playerDistance, distanceOrigin: 'local-player-root',
                        behindCamera: Math.abs(valid.error.degrees[0]) > 90, selectionDecision: S.selectionDecision || null,
                        error: valid.error.degrees, angle: valid.error.angle, input: values, gains: owned.gains, worldStep: world, actionName: owned.actionName,
                        source: 'owned RotateActionClient.OnUpdate', targetPointMode: 'head', pointSource: valid.pointSource || valid.actor.pointSource,
                        headNodeName: valid.actor.boneName, targetPoint: valid.point, headTransformPosition: valid.headTransformPosition, chestReference: valid.chestReference, cameraPosition: ctx.position, cameraBefore: ctx.euler, settingsRevision: S.settings.revision(), settingsValues: S.settings.snapshot() };
                    S.calibration.gains = owned.gains; S.metrics.applied++; S.metrics.headApplied++;
                    if (this.aimAudit.behindCamera) S.metrics.behindApplied++;
                    S.metrics.maxInputStep = Math.max(S.metrics.maxInputStep, Math.hypot(values[0], values[1])); S.metrics.maxWorldStep = Math.max(S.metrics.maxWorldStep, Math.hypot(world[0], world[1]));
                    if (!S.effectPending) S.effectPending = { at: now, before: ctx.euler.slice(), targetId: valid.id, errorBefore: valid.error.angle, world: [0, 0], localId: ctx.id, interrupted: false };
                    if (S.effectPending.targetId === valid.id) { S.effectPending.world[0] += world[0]; S.effectPending.world[1] += world[1]; }
                } catch (e) {
                    if (this.aimToken) { try { transaction.end(this.aimToken); } catch (restoreError) { e = new Error(String(e) + '; ' + String(restoreError)); } this.aimToken = null; }
                    R.free(this.keyLease); this.keyLease = 0; noteIssue(e, 'input');
                }
            },
            onLeave: function () {
                if (this.aimToken) {
                    try {
                        // Restoration precedes observation: a failing diagnostic cannot strand our input delta.
                        var report = transaction.end(this.aimToken); this.aimToken = null;
                        if (!report.restored) throw new Error('Temporary rotate key ownership lost');
                        S.metrics.restored++;
                        var after = feedbackAngles(this.self), measured = null;
                        this.aimAudit.restored = true; this.aimAudit.consumerBefore = this.anglesBefore; this.aimAudit.consumerAfter = after;
                        if (after && this.anglesBefore) {
                            measured = after.map(function (v, i) { return H.wrap(v - this.anglesBefore[i]); }, this);
                            var expected = this.aimAudit.worldStep, mismatch = Math.hypot(measured[0] - expected[0], measured[1] - expected[1]);
                            S.responseChecks++; if (mismatch <= 0.035 && Math.hypot(measured[0], measured[1]) > 0.001) S.matchedResponses++;
                            if (mismatch > 0.035) {
                                S.metrics.nativeRotationVariations = (S.metrics.nativeRotationVariations || 0) + 1;
                                // Recoil/reset/follow can change final angles after the normal key was consumed.
                                // This is diagnostic data, never an enable switch or a reason to detach the hook.
                                if (S.metrics.nativeRotationVariations <= 4) log('NATIVE_ROTATION_VARIATION', { expected: expected, measured: measured, mismatch: mismatch, keyAlreadyRestored: true, assistanceContinues: true });
                            }
                            if (!S.responseValidated && S.matchedResponses >= 4) { S.responseValidated = true; log('RESPONSE_VERIFIED', { checks: S.responseChecks, matched: S.matchedResponses, source: 'actual consumed client yaw/pitch', diagnosticOnly: true }); }
                        }
                        this.aimAudit.measuredWorldStep = measured;
                        if (S.metrics.audit.length < 16 || S.pendingSettingsAudits > 0 || (this.aimAudit.behindCamera && S.metrics.rearInputAudits < 12)) {
                            if (this.aimAudit.behindCamera) S.metrics.rearInputAudits++;
                            S.metrics.audit.push(this.aimAudit); if (S.metrics.audit.length > 64) S.metrics.audit.shift();
                            if (S.pendingSettingsAudits > 0) S.pendingSettingsAudits--; log('INPUT_APPLIED', this.aimAudit);
                        }
                    } catch (e) { noteIssue(e, 'feedback'); }
                    finally { R.free(this.keyLease); this.keyLease = 0; }
                }
                if (this.aimStarted) { var ms = Date.now() - this.aimStarted; S.metrics.maxInputMs = Math.max(S.metrics.maxInputMs, ms); S.metrics.recentInputMaxMs = Math.max(S.metrics.recentInputMaxMs, ms); S.metrics.inputWorkMs += ms; }
            }
        });
    }
    function observeEffect(ctx, now) {
        var p = S.effectPending; if (!p || now - p.at < 0.18) return; S.effectPending = null;
        if (!ctx || ctx.id !== p.localId || p.interrupted) return;
        var after = ctx.euler.slice(), delta = [H.wrap(after[1] - p.before[1]), H.wrap(after[0] - p.before[0])];
        var projected = delta[0] * p.world[0] + delta[1] * p.world[1];
        if (Math.hypot(delta[0], delta[1]) > 0.01 && projected > 0) S.cameraConfirmations++;
        var effect = { at: now, elapsed: now - p.at, cameraBefore: p.before, cameraAfter: after, cameraYawPitchDelta: delta, requestedWorldSum: p.world,
            targetId: p.targetId, noObservedManualInput: true, sameTarget: !!S.target && S.target.id === p.targetId, errorBefore: p.errorBefore,
            errorNow: S.target && S.target.id === p.targetId ? S.target.error.angle : null, cameraConfirmations: S.cameraConfirmations };
        S.metrics.effects++; if (S.metrics.effectAudit.length < 12) { S.metrics.effectAudit.push(effect); log('EFFECT_OBSERVED', effect); }
    }
    function sampleFps(now, frame) {
        var f = S.fps;
        if (!Number.isFinite(now) || !Number.isInteger(frame)) return;
        if (f.at === null || now < f.at || frame < f.frame) { f.at = now; f.frame = frame; f.measured = null; f.sampledAt = null; return; }
        if (now - f.at < 1) return;
        var value = (frame - f.frame) / (now - f.at);
        f.measured = Number.isFinite(value) && value >= 0 && value <= 1000 ? value : null;
        f.sampledAt = now; f.at = now; f.frame = frame;
    }
    function report(now) {
        var m = S.metrics, b = globalThis.__fridmanRigView;
        log('STATUS', { revision: S.revision, targetPointMode: 'head', headApi: { field: !!F.head, positionGetter: !!A.headPoint, bodyFallback: false }, phase: S.phase, desired: S.desired, enabled: S.enabled, localId: S.localId, enemyCache: S.actors.length, targetId: S.target ? S.target.id : null,
            selectionMode: 'nearest-360-no-range', distanceOrigin: 'local-player-root', coneLimit: null, distanceLimit: null, settingsUpperLimits: false, selectionDecision: S.selectionDecision || null,
            inputProfile: S.calibration.mode, axisModel: 'symmetric-native-key', speedModel: 'response-and-angular-rate', inputVectorCap: null, responseValidated: S.responseValidated, responseChecks: S.responseChecks, cameraConfirmations: S.cameraConfirmations, nativeGetterCount: Object.keys(fastGetters).length, selectedFpsCap: C(A.fps, null, null, 'int'), gains: S.calibration.gains, noFire: true, noThroughWalls: true, manualPriority: 'right-touch/look/gyro/native input mode; switch never changes automatically', automaticShutdown: false, feedbackAffectsEnabled: false,
            inputBinding: S.inputBinding, inputDiagnostics: { consumerEntries: S.metrics.consumerEntries || 0, skips: S.metrics.inputSkips || {}, lastSkip: S.metrics.lastInputSkip || null },
            errors: S.metrics.issues || 0, buttonPresses: S.buttonPresses, uiSelfTested: S.uiSelfTested,
            menuVisibility: S.menuVisibility ? { ready: S.menuVisibility.ready, phase: S.menuVisibility.phase, hidden: S.menuVisibility.hidden, nativePresses: S.menuVisibility.nativePresses } : null,
            settingsValues: S.settings.snapshot(), settingsRevision: S.settings.revision(), settingsPanel: S.settingsPanel ? { phase: S.settingsPanel.phase, ready: S.settingsPanel.ready, visible: S.settingsPanel.visible, nativePresses: S.settingsPanel.nativePresses } : null,
            counters: { evaluations: m.evaluations, eligible: m.eligible, hidden: m.hidden, blocked: m.blocked, invalidGeometry: m.invalidGeometry, headApplied: m.headApplied, missingHead: m.missingHead, headBindingSkips: m.headBindingSkips, headGetterFallbacks: m.headGetterFallbacks, behindApplied: m.behindApplied, selectionDecisions: m.selectionDecisions, rearSelections: m.rearSelections, dead: m.dead, manualPauses: m.manualPauses, lockPauses: m.lockPauses, applied: m.applied, restored: m.restored, calibrationPulses: m.pulses, effects: m.effects, nativeModePauses: m.nativeModePauses || 0, nativeRotationVariations: m.nativeRotationVariations || 0, feedbackSamplesSkipped: m.feedbackSamplesSkipped || 0, consumerRejections: m.consumerRejections || {} },
            performance: { maxInputMs: m.maxInputMs, maxServiceMs: m.maxServiceMs, recentInputMaxMs: m.recentInputMaxMs, recentServiceMaxMs: m.recentServiceMaxMs, maxDiscoveryMs: m.maxDiscoveryMs, maxWorldStep: m.maxWorldStep,
                measuredGameFps: S.fps.measured, fpsSource: 'game-frame-count/monotonic-real-time-independent-of-bones', fpsSampleAgeSeconds: S.fps.sampledAt === null ? null : now - S.fps.sampledAt, selectorSoftBudgetMs: 1, actorsPerSelectionMaximum: 3, targetUpdatesHz: 30 }, bonesState: b ? { enabled: b.enabled, rigs: b.groups.length } : null });
        S.nextReport = now + 12; m.recentInputMaxMs = 0; m.recentServiceMaxMs = 0;
    }
    R.onFrame = function (now, frame) {
        previous(now, frame); S.now = now; S.frame = frame; sampleFps(now, frame);
        var started = Date.now();
        try {
            if (S.initAt === null) { S.initAt = now + 2; return; }
            if (!S.ready) {
                if (now < S.initAt) return;
                if (!S.apiReady) { initApi(); S.apiReady = true; }
                if (!S.uiReady) { initUi(); S.uiReady = true; }
                if (!S.uiSelfTested) uiSelfTest(); installInputHook(); S.ready = true; S.enabled = S.desired; S.phase = S.desired ? 'ready' : 'off'; S.nextReport = now + 2; log('READY', { revision: S.revision, targetPointMode: 'head', noBodyFallback: true, inputConsumerResolved: true, responseValidated: false, selectedFpsCap: C(A.fps, null, null, 'int') }); return;
            }
            if (S.enabled !== S.desired) S.requestEnabled(S.desired);
            if (S.paintDirty) paint();
            if (!S.enabled) { if (now >= S.nextReport) report(now); return; }
            var ctx = context(now);
            // Feedback is observed at the normal consumer; only the user controls ON/OFF.
            if (!ctx) { S.target = null; if (now >= S.nextReport) report(now); return; }
            serviceInputBinding(now, ctx.id);
            observeEffect(ctx, now);
            if (!S.scan && now >= S.nextScan) beginScan(now);
            if (S.scan) discoveryStep();
            if (now >= S.nextSelection) { S.nextSelection = now + 1 / 30; updateSelection(ctx, now); }
            if (now >= S.nextReport) report(now);
        } catch (e) { noteIssue(e, 'frame'); if (!S.ready) S.initAt = now + 2; }
        finally { var ms = Date.now() - started; S.metrics.maxServiceMs = Math.max(S.metrics.maxServiceMs, ms); S.metrics.recentServiceMaxMs = Math.max(S.metrics.recentServiceMaxMs, ms); }
    };
})();


/* Native Unity settings panel. Own Buttons/Text and an in-panel numeric keypad;
 * no browser, OS-keyboard assumptions, game settings, PlayerPrefs or network access.
 * UI is built one widget per game frame. It never owns the AIM enable switch.
 */
(function () {
    'use strict';
    var R = globalThis.__fridmanRigCore, S = globalThis.__fridmanSoftAim, G = globalThis.__fridmanAimSettings;
    if (!R || !S || !G || !S.settings || S.settingsPanel) throw new Error('Settings panel dependencies/identity');
    var previous = R.onFrame, M = R.method, C = R.call, A = {}, UI = {}, PREFIX = 'FridMan.SoftAim.Settings.v1';
    var panelBoot = (globalThis.__fridmanAimBoot31 || {}).settingsPanel || null;
    var P = S.settingsPanel = {
        phase: 'waiting', ready: false, visible: false, openRequested: !!(panelBoot && panelBoot.openRequested), editor: null, dirty: false,
        draft: {}, buttons: [], valueTexts: {}, queue: [], nativePresses: 0, actions: 0, errors: [],
        metrics: { widgetsBuilt: 0, maxServiceMs: 0, maxWidgetMs: 0 }, referenceResolution: [1600, 720]
    };
    function log(event, data) { R.log('AIM_SETTINGS_' + event, data); }
    function v2(x, y) { var p = Memory.alloc(8); p.writeFloat(x); p.add(4).writeFloat(y); return p; }
    function keep(obj) { return R.hold(obj); }
    function ref(handle) { return R.get(handle); }
    function caption(handle, text) { if (handle) C(A.textSet, ref(handle), [R.string(text)]); }
    function textRead(handle) { return handle ? R.text(C(A.textGet, ref(handle))) : null; }
    function layout(tr, x, y, w, h) {
        C(A.anchorMin, tr, [v2(0, 1)]); C(A.anchorMax, tr, [v2(0, 1)]); C(A.pivot, tr, [v2(0, 1)]);
        C(A.anchored, tr, [v2(x, y)]); C(A.size, tr, [v2(w, h)]);
    }
    function node(name, parent, x, y, w, h, color) {
        var go = R.create('UnityEngine.GameObject'); C(A.ctor, go, [R.string(PREFIX + '.' + name)]);
        C(A.add, go, [R.type('UnityEngine.RectTransform')]);
        var tr = C(A.tr, go); C(A.parent, tr, [C(A.tr, parent), R.bool(false)]); layout(tr, x, y, w, h);
        if (color) {
            var image = C(A.add, go, [R.type('UnityEngine.UI.Image')]);
            C(A.imageColor, image, [R.color(color[0], color[1], color[2], color[3])]); C(A.imageRay, image, [R.bool(true)]);
        }
        return go;
    }
    function label(name, parent, text, x, y, w, h, size, alignment) {
        var go = node(name, parent, x, y, w, h), t = C(A.add, go, [R.type('UnityEngine.UI.Text')]);
        C(A.font, t, [ref(P.font)]); C(A.fontSize, t, [R.i32(size || 22)]); C(A.alignment, t, [R.i32(alignment === undefined ? 3 : alignment)]);
        C(A.textColor, t, [R.color(0.93, 0.91, 1, 1)]); C(A.textRay, t, [R.bool(false)]); C(A.textSet, t, [R.string(text)]);
        return keep(t);
    }
    function button(name, parent, text, x, y, w, h, action, color) {
        var go = node(name, parent, x, y, w, h, color || [0.24, 0.17, 0.40, 1]), b = C(A.add, go, [R.type('UnityEngine.UI.Button')]);
        var t = label(name + '.Label', go, text, 0, 0, w, h, text.length > 10 ? 21 : 26, 4), bh = keep(b);
        P.buttons.push({ handle: bh, action: action, name: name, go: keep(go), text: t });
        UI[name] = { go: go, button: b, text: t };
        return { go: go, button: b, text: t };
    }
    function setActive(handle, enabled) { C(A.setActive, ref(handle), [R.bool(enabled)]); }
    function message(text) { caption(P.message, text); P.messageText = text; }
    function refreshDraft() {
        var values = S.settings.snapshot();
        G.specs.forEach(function (s) { P.draft[s.key] = G.format(s.key, values[s.key]); caption(P.valueTexts[s.key], P.draft[s.key]); });
        P.dirty = false;
    }
    function mainPage() { P.editor = null; setActive(P.main, true); setActive(P.pad, false); }
    P.setVisible = function (value, provenance) {
        P.openRequested = !!value;
        if (!P.ready) { log('OPEN_REQUESTED', { desiredOpen: P.openRequested, phase: P.phase, provenance: provenance || 'api', aimDesiredUnchanged: S.desired }); return false; }
        if (P.openRequested && !P.dirty) refreshDraft();
        P.visible = P.openRequested; mainPage(); setActive(P.panel, P.visible);
        log('VISIBILITY', { visible: P.visible, provenance: provenance || 'api', aimDesired: S.desired, aimEnabled: S.enabled, values: S.settings.snapshot() });
        return true;
    };
    P.edit = function (key) {
        if (!P.ready || !P.visible || !G.spec(key)) return false;
        P.editor = { key: key, buffer: P.draft[key], fresh: true };
        caption(P.editTitle, G.spec(key).label); caption(P.editValue, P.editor.buffer);
        caption(P.editHint, 'Any finite number, 0 or above. No upper limit.');
        setActive(P.main, false); setActive(P.pad, true); return true;
    };
    P.key = function (key) {
        var e = P.editor; if (!e) return false;
        if (key === 'cancel') { mainPage(); return true; }
        if (key === 'ok') {
            var s = G.spec(e.key), number = G.parse(e.buffer);
            if (number === null) { caption(P.editHint, 'Enter a finite number, 0 or above.'); return false; }
            P.draft[e.key] = G.format(e.key, number); caption(P.valueTexts[e.key], P.draft[e.key]); P.dirty = true;
            mainPage(); message('Draft changed. Tap APPLY.'); return true;
        }
        if (key === 'del') e.buffer = e.buffer.slice(0, -1);
        else if (key === '.') {
            if (e.fresh || !e.buffer) e.buffer = '0.';
            else if (e.buffer.indexOf('.') < 0) e.buffer += '.';
        } else if (/^\d$/.test(key)) {
            if (e.fresh || e.buffer === '0') e.buffer = key;
            else e.buffer += key;
        } else return false;
        e.fresh = false; caption(P.editValue, e.buffer || '_'); return true;
    };
    P.nudge = function (key, direction) {
        if (!P.ready || !P.visible || P.editor) return false;
        var value = S.settings.nudge(key, P.draft[key], direction); if (value === null) return false;
        P.draft[key] = value; P.dirty = true; caption(P.valueTexts[key], value); message('Draft changed. Tap APPLY.'); return true;
    };
    P.applyDraft = function (provenance) {
        if (!P.ready || !P.visible || P.editor) return { ok: false, error: 'Open the settings page first.' };
        // Read actual displayed Unity Text, not just a JS cache, before committing all values atomically.
        var draft = {}; G.specs.forEach(function (s) { draft[s.key] = textRead(P.valueTexts[s.key]); });
        var before = { desired: S.desired, enabled: S.enabled, applied: S.metrics.applied, restored: S.metrics.restored };
        var result = S.applySettings(draft, provenance || 'panel');
        if (result.ok) { refreshDraft(); message('APPLIED. No restart needed.'); }
        else message(result.error);
        log('APPLY', { provenance: provenance || 'panel', ok: result.ok, changed: !!result.changed, values: S.settings.snapshot(), draft: draft,
            aimDesiredBefore: before.desired, aimDesiredAfter: S.desired, aimEnabledBefore: before.enabled, aimEnabledAfter: S.enabled,
            appliedBefore: before.applied, appliedAfter: S.metrics.applied, restoredBefore: before.restored, restoredAfter: S.metrics.restored });
        return result;
    };
    P.resetDraft = function () {
        if (!P.ready || !P.visible || P.editor) return false;
        var values = S.settings.defaults(); G.specs.forEach(function (s) { P.draft[s.key] = G.format(s.key, values[s.key]); caption(P.valueTexts[s.key], P.draft[s.key]); });
        P.dirty = true; message('Defaults loaded. Tap APPLY.'); return true;
    };
    P.handleButton = function (pressed, provenance) {
        var entry = P.buttons.find(function (b) { return pressed.equals(ref(b.handle)); });
        if (!entry) return false;
        P.actions++; if (provenance === 'native-button') P.nativePresses++;
        // All actions are scoped to our own held Button objects; game/FPS/BONES/AIM buttons are ignored.
        if (entry.name === 'Open') P.setVisible(!P.openRequested, provenance);
        else if (entry.name === 'Close') P.setVisible(false, provenance);
        else if (P.ready && P.visible) {
            var a = entry.action;
            if (a.kind === 'edit') P.edit(a.key);
            else if (a.kind === 'nudge') P.nudge(a.key, a.direction);
            else if (a.kind === 'key' && P.editor) P.key(a.key);
            else if (a.kind === 'apply') P.applyDraft(provenance);
            else if (a.kind === 'reset') P.resetDraft();
        }
        log('BUTTON', { name: entry.name, action: entry.action, provenance: provenance || 'api', nativePresses: P.nativePresses, visible: P.visible, editor: P.editor ? P.editor.key : null, aimDesired: S.desired });
        return true;
    };
    function geometry(goHandle) {
        var tr = C(A.tr, ref(goHandle)), p = C(A.anchoredGet, tr, null, 'value'), size = C(A.sizeGet, tr, null, 'value');
        return { position: [p.readFloat(), p.add(4).readFloat()], size: [size.readFloat(), size.add(4).readFloat()] };
    }
    P.readback = function () {
        var captions = {}; G.specs.forEach(function (s) { captions[s.key] = textRead(P.valueTexts[s.key]); });
        return { phase: P.phase, ready: P.ready, visible: P.visible, editor: P.editor ? P.editor.key : null, dirty: P.dirty,
            values: S.settings.snapshot(), displayedValues: captions, optionRevision: S.settings.revision(),
            button: P.openGo ? geometry(P.openGo) : null, panel: P.panel ? geometry(P.panel) : null,
            nativePresses: P.nativePresses, actions: P.actions, widgetCount: P.metrics.widgetsBuilt, errors: P.errors.slice(),
            aimDesired: S.desired, aimEnabled: S.enabled, sessionOnly: true, numericEntry: 'owned-in-panel-keypad', selectionMode: 'nearest-360-no-range', upperValueLimits: false, bootRestore: P.bootRestore || null,
            referenceResolution: P.referenceResolution.slice(), maxServiceMs: P.metrics.maxServiceMs, maxWidgetMs: P.metrics.maxWidgetMs };
    };
    function initApi() {
        var GO = 'UnityEngine.GameObject', RECT = 'UnityEngine.RectTransform', TEXT = 'UnityEngine.UI.Text', IMAGE = 'UnityEngine.UI.Image';
        A.find = M(GO, 'Find', ['System.String'], GO); A.ctor = M(GO, '.ctor', ['System.String'], 'System.Void'); A.add = M(GO, 'AddComponent', ['System.Type'], 'UnityEngine.Component');
        A.tr = M(GO, 'get_transform', [], 'UnityEngine.Transform'); A.comp = M(GO, 'GetComponent', ['System.Type'], 'UnityEngine.Component');
        A.parent = M('UnityEngine.Transform', 'SetParent', ['UnityEngine.Transform', 'System.Boolean'], 'System.Void');
        A.setActive = M(GO, 'SetActive', ['System.Boolean'], 'System.Void'); A.destroy = M('UnityEngine.Object', 'Destroy', ['UnityEngine.Object'], 'System.Void');
        A.anchorMin = M(RECT, 'set_anchorMin', ['UnityEngine.Vector2'], 'System.Void'); A.anchorMax = M(RECT, 'set_anchorMax', ['UnityEngine.Vector2'], 'System.Void'); A.pivot = M(RECT, 'set_pivot', ['UnityEngine.Vector2'], 'System.Void');
        A.anchored = M(RECT, 'set_anchoredPosition', ['UnityEngine.Vector2'], 'System.Void'); A.size = M(RECT, 'set_sizeDelta', ['UnityEngine.Vector2'], 'System.Void');
        A.anchoredGet = M(RECT, 'get_anchoredPosition', [], 'UnityEngine.Vector2'); A.sizeGet = M(RECT, 'get_sizeDelta', [], 'UnityEngine.Vector2');
        A.imageColor = M(IMAGE, 'set_color', ['UnityEngine.Color'], 'System.Void'); A.imageRay = M(IMAGE, 'set_raycastTarget', ['System.Boolean'], 'System.Void');
        A.fontGet = M(TEXT, 'get_font', [], 'UnityEngine.Font'); A.font = M(TEXT, 'set_font', ['UnityEngine.Font'], 'System.Void'); A.fontSize = M(TEXT, 'set_fontSize', ['System.Int32'], 'System.Void');
        A.alignment = M(TEXT, 'set_alignment', ['UnityEngine.TextAnchor'], 'System.Void'); A.textColor = M(TEXT, 'set_color', ['UnityEngine.Color'], 'System.Void'); A.textRay = M(TEXT, 'set_raycastTarget', ['System.Boolean'], 'System.Void');
        A.textGet = M(TEXT, 'get_text', [], 'System.String'); A.textSet = M(TEXT, 'set_text', ['System.String'], 'System.Void');
        A.press = M('UnityEngine.UI.Button', 'Press', [], 'System.Void');
        log('API_READY', { exactSignaturesResolved: 26, validationBeforeOwnUiCreation: true, ownUnityUiOnly: true });
        var base = C(A.find, null, [R.string('FridMan.FPS.Cap')]), fontGo = C(A.find, null, [R.string('FridMan.Bones.Label')]);
        if (!R.alive(base) || !R.alive(fontGo)) throw new Error('Preserved FPS/BONES UI not ready');
        P.base = keep(base); P.font = keep(C(A.fontGet, C(A.comp, fontGo, [R.type(TEXT)])));
        var old = C(A.find, null, [R.string(PREFIX + '.Panel')]); if (R.alive(old)) C(A.destroy, null, [old]);
        old = C(A.find, null, [R.string(PREFIX + '.Open')]); if (R.alive(old)) C(A.destroy, null, [old]);
        P.hook = Interceptor.attach(A.press.readPointer(), { onEnter: function (args) {
            try { P.handleButton(args[0], 'native-button'); }
            catch (e) { P.errors.push(String(e.stack || e)); message('Settings action failed; AIM unchanged.'); log('ISSUE', { error: String(e), aimDesiredUnchanged: S.desired }); }
        } });
    }
    function controlsSelfTest() {
        if (P.nativePresses || P.openRequested || P.dirty || P.editor) { P.selfTest = { skipped: true, reason: 'User already owns the open/draft controls.' }; log('SELFTEST', P.selfTest); return; }
        var baseline = S.settings.snapshot(), desired = S.desired, enabled = S.enabled, applied = S.metrics.applied, restored = S.metrics.restored;
        var trial = baseline.tau < 0.8 ? 0.8 : 0.32, trialRevision = null, expectedTrial = null;
        function press(name) {
            var entry = P.buttons.find(function (b) { return b.name === name; });
            if (!entry || !P.handleButton(ref(entry.handle), 'handler-self-test')) throw new Error('Settings self-test button: ' + name);
        }
        try {
            press('Open'); press('Value.tau');
            G.format('tau', trial).split('').forEach(function (key) { press('Key.' + key); }); press('Key.ok');
            var draftReadback = textRead(P.valueTexts.tau), unchangedUntilApply = S.settings.values.tau === baseline.tau;
            press('Apply'); trialRevision = S.settings.revision(); expectedTrial = S.settings.snapshot();
            if (S.settings.values.tau !== trial || !unchangedUntilApply) throw new Error('Numeric editor/APPLY did not reach live settings');
            G.specs.forEach(function (s) { caption(P.valueTexts[s.key], G.format(s.key, baseline[s.key])); });
            P.applyDraft('handler-self-test-restore'); press('Close');
            var after = S.settings.snapshot(), equal = JSON.stringify(after) === JSON.stringify(baseline);
            if (!equal || desired !== S.desired || enabled !== S.enabled || applied !== S.metrics.applied || restored !== S.metrics.restored) throw new Error('Settings self-test changed unrelated state');
            P.selfTest = { passed: true, numericDraftTextReadback: draftReadback, liveValueAfterApply: trial, draftDidNotApplyEarly: unchangedUntilApply,
                valuesRestored: equal, originalValues: baseline, finalValues: after, aimDesiredUnchanged: desired === S.desired, aimEnabledUnchanged: enabled === S.enabled,
                noNormalInputStepDuringRoundTrip: applied === S.metrics.applied, sameFrameSynchronousRoundTrip: true, nativePressNotSynthesized: true, physicalPressObserved: false,
                cameraEffectOfTrialNotClaimed: true };
            log('SELFTEST', P.selfTest);
        } finally {
            // A failed UI test cannot leave its temporary trial behind or overwrite a later user edit.
            if (trialRevision !== null && S.settings.revision() === trialRevision && JSON.stringify(S.settings.snapshot()) === JSON.stringify(expectedTrial)) S.applySettings(baseline, 'handler-self-test-cleanup');
            if (!P.nativePresses) { refreshDraft(); P.setVisible(false, 'handler-self-test-cleanup'); }
        }
    }
    function plan() {
        P.phase = 'building';
        function job(fn) { P.queue.push(fn); }
        job(function () { var b = button('Open', ref(P.base), 'AIM SETTINGS', 24, -326, 250, 88, { kind: 'open' }, [0.12, 0.20, 0.29, 0.97]); P.openGo = keep(b.go); });
        job(function () { P.panel = keep(node('Panel', ref(P.base), 288, -16, 500, 650, [0.07, 0.06, 0.13, 0.98])); setActive(P.panel, false); });
        job(function () { label('Title', ref(P.panel), 'AIM | NEAREST 360', 18, -12, 390, 44, 28, 3); });
        job(function () { button('Close', ref(P.panel), 'X', 434, -10, 50, 44, { kind: 'close' }); });
        job(function () { P.main = keep(node('Main', ref(P.panel), 0, -68, 500, 576)); });
        job(function () { P.pad = keep(node('Keypad', ref(P.panel), 0, -68, 500, 576)); setActive(P.pad, false); });
        job(function () { label('Help', ref(P.main), 'NEAREST 360 | no cone / range limit', 18, 0, 460, 30, 20, 3); });
        G.specs.forEach(function (s, i) {
            var y = -42 - i * 75;
            job(function () { label('Label.' + s.key, ref(P.main), s.label, 18, y, 160, 52, 21, 3); });
            job(function () { button('Minus.' + s.key, ref(P.main), '-', 180, y, 48, 52, { kind: 'nudge', key: s.key, direction: -1 }); });
            job(function () { P.valueTexts[s.key] = button('Value.' + s.key, ref(P.main), G.format(s.key, S.settings.snapshot()[s.key]), 236, y, 160, 52, { kind: 'edit', key: s.key }, [0.13, 0.13, 0.23, 1]).text; });
            job(function () { button('Plus.' + s.key, ref(P.main), '+', 404, y, 48, 52, { kind: 'nudge', key: s.key, direction: 1 }); });
        });
        job(function () { label('Tip', ref(P.main), 'Smooth UP / speed DOWN = softer aim', 18, -426, 464, 40, 20, 3); });
        job(function () { button('Apply', ref(P.main), 'APPLY', 18, -478, 220, 52, { kind: 'apply' }, [0.12, 0.35, 0.28, 1]); });
        job(function () { button('Defaults', ref(P.main), 'DEFAULTS', 252, -478, 230, 52, { kind: 'reset' }); });
        job(function () { P.message = label('Message', ref(P.main), 'Session settings. APPLY to use values.', 18, -536, 464, 38, 19, 3); });
        job(function () { P.editTitle = label('EditTitle', ref(P.pad), '', 18, 0, 464, 38, 24, 3); });
        job(function () { P.editValue = label('EditValue', ref(P.pad), '', 18, -48, 464, 60, 36, 4); });
        job(function () { P.editHint = label('EditHint', ref(P.pad), '', 18, -108, 464, 30, 20, 4); });
        ['7','8','9','4','5','6','1','2','3','.','0','del'].forEach(function (key, index) {
            job(function () { button('Key.' + key, ref(P.pad), key === 'del' ? 'DEL' : key, 24 + (index % 3) * 154, -154 - Math.floor(index / 3) * 78, 144, 64, { kind: 'key', key: key }); });
        });
        job(function () { button('Key.cancel', ref(P.pad), 'CANCEL', 24, -480, 220, 58, { kind: 'key', key: 'cancel' }); });
        job(function () { button('Key.ok', ref(P.pad), 'OK', 258, -480, 220, 58, { kind: 'key', key: 'ok' }, [0.12, 0.35, 0.28, 1]); });
        job(function () {
            refreshDraft(); P.ready = true; P.phase = 'ready'; mainPage(); P.visible = P.openRequested; setActive(P.panel, P.visible);
            if (panelBoot && !P.nativePresses) {
                var saved = panelBoot.displayedValues || panelBoot.draft || {};
                G.specs.forEach(function (s) { if (typeof saved[s.key] === 'string') { P.draft[s.key] = saved[s.key]; caption(P.valueTexts[s.key], saved[s.key]); } });
                P.dirty = !!panelBoot.dirty;
                if (P.visible && panelBoot.editor && G.spec(panelBoot.editor.key)) {
                    P.edit(panelBoot.editor.key); P.editor.buffer = String(panelBoot.editor.buffer); P.editor.fresh = !!panelBoot.editor.fresh;
                    caption(P.editValue, P.editor.buffer || '_');
                }
                P.bootRestore = { nativeDraftRestoredWithoutApply: true, draft: Object.assign({}, P.draft), dirty: P.dirty,
                    visible: P.visible, editor: P.editor ? Object.assign({}, P.editor) : null, ignoredLegacyKeys: ['cone', 'distance'] };
            }
            log('READY', P.readback());
        });
        job(controlsSelfTest);
    }
    R.onFrame = function (now, frame) {
        previous(now, frame);
        if (!S.ready || !S.ui || P.phase === 'unavailable' || (P.ready && !P.queue.length)) return;
        var started = Date.now();
        try {
            if (P.phase === 'waiting') { initApi(); plan(); return; }
            if (P.queue.length) { var fn = P.queue.shift(), at = Date.now(); fn(); P.metrics.widgetsBuilt++; P.metrics.maxWidgetMs = Math.max(P.metrics.maxWidgetMs, Date.now() - at); }
        } catch (e) {
            P.errors.push(String(e.stack || e)); P.phase = 'unavailable';
            log('ISSUE', { error: String(e.stack || e), panelOnly: true, aimDesiredUnchanged: S.desired, aimEnabledUnchanged: S.enabled });
        } finally { P.metrics.maxServiceMs = Math.max(P.metrics.maxServiceMs, Date.now() - started); }
    };
})();


/* Owned overlay collapse/expand control. UI only: no feature, input, camera or FPS-setting writes.
 * Four existing controls and their settings panel move under one transparent stretched RectTransform.
 * The small +/- Button is its SIBLING, so it remains visible and tappable while the group is hidden.
 * No native polling after incremental construction; only exact own Button.Press events change visibility.
 */
(function () {
    'use strict';
    var R = globalThis.__fridmanRigCore, S = globalThis.__fridmanSoftAim, B = globalThis.__fridmanRigView;
    if (!R || !S || !B || globalThis.__fridmanMenuVisibility) throw new Error('Menu visibility dependencies/identity');
    var M = R.method, C = R.call, previous = R.onFrame, A = {}, PREFIX = 'FridMan.Menu.Visibility.v1';
    var U = globalThis.__fridmanMenuVisibility = S.menuVisibility = {
        phase: 'waiting', ready: false, hidden: !!((globalThis.__fridmanAimBoot31 || {}).menuHidden), nativePresses: 0, actions: 0, targets: [], queue: [], errors: [],
        metrics: { jobs: 0, maxServiceMs: 0, maxJobMs: 0 }, buttonPosition: [24, -430], buttonSize: [64, 56]
    };
    function log(event, data) { R.log('MENU_' + event, data); }
    function ref(h) { return R.get(h); }
    function keep(o) { if (!R.alive(o)) throw new Error('Owned UI reference not alive'); return R.hold(o); }
    function v2(x, y) { var p = Memory.alloc(8); p.writeFloat(x); p.add(4).writeFloat(y); return p; }
    function pair(p) { return [p.readFloat(), p.add(4).readFloat()]; }
    function active(go, enabled) { C(A.active, go, [R.bool(enabled)]); }
    function geometry(go) {
        var tr = C(A.tr, go);
        return { position: pair(C(A.anchoredGet, tr, null, 'value')), size: pair(C(A.sizeGet, tr, null, 'value')) };
    }
    function rectangle(go) {
        var p = C(A.rect, C(A.tr, go), null, 'value');
        return [p.readFloat(), p.add(4).readFloat(), p.add(8).readFloat(), p.add(12).readFloat()];
    }
    function equalGeometry(a, b) {
        return a.position.concat(a.size).every(function (v, i) { return Math.abs(v - b.position.concat(b.size)[i]) < .01; });
    }
    function parentIs(go, parent) { return R.id(C(A.parentGet, C(A.tr, go))) === R.id(C(A.tr, parent)); }
    function state() {
        var P = S.settingsPanel;
        return { aimDesired: S.desired, aimEnabled: S.enabled, bonesDesired: B.desired, bonesEnabled: B.enabled,
            settings: S.settings.snapshot(), fpsCap: C(A.fps, null, null, 'int'),
            settingsPanel: { visible: P.visible, openRequested: P.openRequested, dirty: P.dirty,
                editor: P.editor ? { key: P.editor.key, buffer: P.editor.buffer, fresh: P.editor.fresh } : null,
                draft: Object.assign({}, P.draft) } };
    }
    function create(name, parent) {
        var go = R.create('UnityEngine.GameObject'); C(A.ctor, go, [R.string(PREFIX + '.' + name)]);
        C(A.add, go, [R.type('UnityEngine.RectTransform')]);
        C(A.parent, C(A.tr, go), [C(A.tr, parent), R.bool(false)]); return go;
    }
    function layout(tr, x, y, w, h) {
        C(A.anchorMin, tr, [v2(0, 1)]); C(A.anchorMax, tr, [v2(0, 1)]); C(A.pivot, tr, [v2(0, 1)]);
        C(A.anchored, tr, [v2(x, y)]); C(A.size, tr, [v2(w, h)]);
    }
    function caption() { C(A.textSet, ref(U.text), [R.string(U.hidden ? '+' : '-')]); }
    U.readback = function () {
        return { phase: U.phase, ready: U.ready, hidden: U.hidden, nativePresses: U.nativePresses, actions: U.actions,
            button: U.go ? { geometry: geometry(ref(U.go)), caption: R.text(C(A.textGet, ref(U.text))),
                activeSelf: C(A.activeSelf, ref(U.go), null, 'bool'), activeInHierarchy: C(A.activeHierarchy, ref(U.go), null, 'bool'),
                outsideHiddenGroup: parentIs(ref(U.go), ref(U.base)) } : null,
            group: U.group ? { activeSelf: C(A.activeSelf, ref(U.group), null, 'bool'), activeInHierarchy: C(A.activeHierarchy, ref(U.group), null, 'bool'),
                rectangle: rectangle(ref(U.group)), baseRectangle: rectangle(ref(U.base)), noRaycastGraphic: true } : null,
            controls: U.targets.map(function (t) { return { name: t.name, activeSelf: C(A.activeSelf, ref(t.go), null, 'bool'),
                activeInHierarchy: C(A.activeHierarchy, ref(t.go), null, 'bool'), parentIsOwnedGroup: parentIs(ref(t.go), ref(U.group)),
                geometryPreserved: equalGeometry(t.geometry, geometry(ref(t.go))) }; }),
            featureState: state(), errors: U.errors.slice(), maxServiceMs: U.metrics.maxServiceMs, maxJobMs: U.metrics.maxJobMs,
            referenceResolution: [1600, 720], restoresPanelAndDraft: true, visibilityOnly: true };
    };
    U.setHidden = function (value, provenance) {
        if (!U.ready) return false;
        var before = state();
        active(ref(U.group), !value); U.hidden = !!value; caption();
        var after = state(), unchanged = JSON.stringify(before) === JSON.stringify(after);
        if (!unchanged) throw new Error('Visibility changed unrelated feature/panel state');
        var readback = U.readback();
        if (!readback.button.activeInHierarchy || !readback.button.outsideHiddenGroup || readback.group.activeSelf === U.hidden ||
            readback.controls.some(function (t) { return !t.parentIsOwnedGroup || !t.geometryPreserved || (U.hidden && t.activeInHierarchy); })) throw new Error('Owned overlay activation readback mismatch');
        log('VISIBILITY', { provenance: provenance || 'api', featureStateUnchanged: unchanged, readback: readback }); return true;
    };
    U.handleButton = function (pressed, provenance) {
        if (!U.ready || !pressed || !pressed.equals(ref(U.button))) return false;
        U.actions++; if (provenance === 'native-button') U.nativePresses++;
        return U.setHidden(!U.hidden, provenance || 'api');
    };
    function initApi() {
        var GO = 'UnityEngine.GameObject', T = 'UnityEngine.Transform', RECT = 'UnityEngine.RectTransform', TEXT = 'UnityEngine.UI.Text', IMAGE = 'UnityEngine.UI.Image';
        var signatures = [
            ['find', GO, 'Find', ['System.String'], GO], ['ctor', GO, '.ctor', ['System.String'], 'System.Void'],
            ['add', GO, 'AddComponent', ['System.Type'], 'UnityEngine.Component'], ['tr', GO, 'get_transform', [], T],
            ['parent', T, 'SetParent', [T, 'System.Boolean'], 'System.Void'], ['parentGet', T, 'get_parent', [], T],
            ['active', GO, 'SetActive', ['System.Boolean'], 'System.Void'], ['activeSelf', GO, 'get_activeSelf', [], 'System.Boolean'],
            ['activeHierarchy', GO, 'get_activeInHierarchy', [], 'System.Boolean'],
            ['anchorMin', RECT, 'set_anchorMin', ['UnityEngine.Vector2'], 'System.Void'], ['anchorMax', RECT, 'set_anchorMax', ['UnityEngine.Vector2'], 'System.Void'],
            ['pivot', RECT, 'set_pivot', ['UnityEngine.Vector2'], 'System.Void'], ['anchored', RECT, 'set_anchoredPosition', ['UnityEngine.Vector2'], 'System.Void'],
            ['size', RECT, 'set_sizeDelta', ['UnityEngine.Vector2'], 'System.Void'], ['anchoredGet', RECT, 'get_anchoredPosition', [], 'UnityEngine.Vector2'],
            ['sizeGet', RECT, 'get_sizeDelta', [], 'UnityEngine.Vector2'], ['rect', RECT, 'get_rect', [], 'UnityEngine.Rect'],
            ['imageColor', IMAGE, 'set_color', ['UnityEngine.Color'], 'System.Void'], ['imageRay', IMAGE, 'set_raycastTarget', ['System.Boolean'], 'System.Void'],
            ['font', TEXT, 'set_font', ['UnityEngine.Font'], 'System.Void'], ['fontSize', TEXT, 'set_fontSize', ['System.Int32'], 'System.Void'],
            ['alignment', TEXT, 'set_alignment', ['UnityEngine.TextAnchor'], 'System.Void'], ['textColor', TEXT, 'set_color', ['UnityEngine.Color'], 'System.Void'],
            ['textRay', TEXT, 'set_raycastTarget', ['System.Boolean'], 'System.Void'], ['textSet', TEXT, 'set_text', ['System.String'], 'System.Void'],
            ['textGet', TEXT, 'get_text', [], 'System.String'], ['press', 'UnityEngine.UI.Button', 'Press', [], 'System.Void'],
            ['fps', 'UnityEngine.Application', 'get_targetFrameRate', [], 'System.Int32'], ['destroy', 'UnityEngine.Object', 'Destroy', ['UnityEngine.Object'], 'System.Void']
        ];
        signatures.forEach(function (d) { A[d[0]] = M(d[1], d[2], d[3], d[4]); });
        log('API_READY', { exactSignaturesResolved: signatures.length, validationBeforeOwnUiCreation: true, ownOverlayOnly: true });
        var P = S.settingsPanel, base = ref(P.base); if (R.name(base) !== 'FridMan.FPS.Cap') throw new Error('Owned overlay canvas identity');
        U.base = keep(base); U.font = keep(ref(P.font));
        var definitions = [
            ['FPS 30-120', C(A.find, null, [R.string('FridMan.FPS.Cap/FPS 30-120')])],
            ['FridMan.Bones.Toggle', C(A.find, null, [R.string('FridMan.FPS.Cap/FridMan.Bones.Toggle')])],
            ['FridMan.SoftAim.Toggle.v1', ref(S.ui.go)],
            ['FridMan.SoftAim.Settings.v1.Open', ref(P.openGo)], ['FridMan.SoftAim.Settings.v1.Panel', ref(P.panel)]
        ];
        definitions.forEach(function (d) {
            if (!R.alive(d[1]) || R.name(d[1]) !== d[0] || !parentIs(d[1], base)) throw new Error('Owned direct UI child identity: ' + d[0]);
            U.targets.push({ name: d[0], go: keep(d[1]), geometry: geometry(d[1]), moved: false });
        });
    }
    function recover(error) {
        U.errors.push(String(error.stack || error));
        // A UI-only failure must not strand the existing controls or alter feature switches.
        try { if (U.group) active(ref(U.group), true); } catch (_) {}
        U.hidden = false;
        U.targets.forEach(function (t) {
            if (!t.moved) return;
            try { C(A.parent, C(A.tr, ref(t.go)), [C(A.tr, ref(U.base)), R.bool(false)]);
                C(A.anchored, C(A.tr, ref(t.go)), [v2(t.geometry.position[0], t.geometry.position[1])]); t.moved = false; } catch (_) {}
        });
        if (U.hook) { try { U.hook.detach(); } catch (_) {} U.hook = null; }
        // Never destroy a group that still contains an existing control after a failed reparent.
        var disposable = [U.go]; if (U.targets.every(function (t) { return !t.moved; })) disposable.push(U.group);
        disposable.forEach(function (h) { if (h) { try { C(A.destroy, null, [ref(h)]); } catch (_) {} } });
        U.ready = false; U.phase = 'unavailable'; U.queue = [];
        log('ISSUE', { error: String(error.stack || error), featureSwitchesNotWritten: true, existingControlsRestored: U.targets.every(function (t) { return !t.moved; }) });
    }
    function selfTest() {
        if (U.nativePresses) { U.selfTest = { skipped: true, reason: 'User already pressed the visibility control.' }; log('SELFTEST', U.selfTest); return; }
        var before = state(), originalHidden = U.hidden, hidden = null, shown = null;
        try {
            U.setHidden(true, 'handler-self-test'); hidden = U.readback();
            U.setHidden(false, 'handler-self-test'); shown = U.readback();
            U.setHidden(originalHidden, 'handler-self-test-restore');
            var unchanged = JSON.stringify(before) === JSON.stringify(state());
            if (!unchanged || !hidden.button.activeInHierarchy || hidden.group.activeInHierarchy || hidden.controls.some(function (t) { return t.activeInHierarchy; }) || !shown.group.activeInHierarchy) throw new Error('Hide/show native self-test');
            U.selfTest = { passed: true, hiddenReadback: hidden, shownReadback: shown, restoredHidden: U.hidden, featureStateUnchanged: unchanged,
                nativePressNotSynthesized: true, physicalPressObserved: false, sameFrameRoundTrip: true, noSteadyPolling: true };
            log('SELFTEST', U.selfTest);
        } finally { if (U.hidden !== originalHidden) U.setHidden(originalHidden, 'handler-self-test-cleanup'); }
    }
    function plan() {
        U.phase = 'building';
        U.queue.push(function () {
            var go = create('Group', ref(U.base)), tr = C(A.tr, go); U.group = keep(go);
            C(A.anchorMin, tr, [v2(0, 0)]); C(A.anchorMax, tr, [v2(1, 1)]); C(A.pivot, tr, [v2(.5, .5)]);
            C(A.anchored, tr, [v2(0, 0)]); C(A.size, tr, [v2(0, 0)]);
            var a = rectangle(go), b = rectangle(ref(U.base));
            if (Math.abs(a[2] - b[2]) > .01 || Math.abs(a[3] - b[3]) > .01) throw new Error('Group does not fill owned overlay canvas');
        });
        U.queue.push(function () {
            var go = create('Toggle', ref(U.base)); U.go = keep(go); active(go, false);
            layout(C(A.tr, go), U.buttonPosition[0], U.buttonPosition[1], U.buttonSize[0], U.buttonSize[1]);
            var image = C(A.add, go, [R.type('UnityEngine.UI.Image')]); C(A.imageColor, image, [R.color(.10, .12, .18, .96)]); C(A.imageRay, image, [R.bool(true)]);
            U.button = keep(C(A.add, go, [R.type('UnityEngine.UI.Button')]));
        });
        U.queue.push(function () {
            var go = create('Label', ref(U.go)); layout(C(A.tr, go), 0, 0, U.buttonSize[0], U.buttonSize[1]);
            var text = C(A.add, go, [R.type('UnityEngine.UI.Text')]); U.text = keep(text);
            C(A.font, text, [ref(U.font)]); C(A.fontSize, text, [R.i32(34)]); C(A.alignment, text, [R.i32(4)]);
            C(A.textColor, text, [R.color(.94, .96, 1, 1)]); C(A.textRay, text, [R.bool(false)]); caption();
        });
        U.targets.forEach(function (t) { U.queue.push(function () {
            var tr = C(A.tr, ref(t.go)); t.moved = true; C(A.parent, tr, [C(A.tr, ref(U.group)), R.bool(false)]);
            C(A.anchored, tr, [v2(t.geometry.position[0], t.geometry.position[1])]);
            if (!equalGeometry(t.geometry, geometry(ref(t.go)))) throw new Error('Owned control geometry moved: ' + t.name);
        }); });
        U.queue.push(function () {
            U.hook = Interceptor.attach(A.press.readPointer(), { onEnter: function (args) {
                try { U.handleButton(args[0], 'native-button'); } catch (e) { recover(e); }
            } });
            U.ready = true; U.phase = 'ready'; active(ref(U.group), !U.hidden); active(ref(U.go), true); caption(); log('READY', U.readback());
        });
        U.queue.push(selfTest);
    }
    R.onFrame = function (now, frame) {
        previous(now, frame);
        if (U.phase === 'unavailable' || (U.ready && !U.queue.length) || !S.ready || !S.settingsPanel || !S.settingsPanel.ready || S.settingsPanel.queue.length) return;
        var started = Date.now();
        try {
            if (U.phase === 'waiting') { initApi(); plan(); return; }
            if (U.queue.length) { var job = U.queue.shift(), at = Date.now(); job(); U.metrics.jobs++; U.metrics.maxJobMs = Math.max(U.metrics.maxJobMs, Date.now() - at); }
        } catch (e) { recover(e); }
        finally { U.metrics.maxServiceMs = Math.max(U.metrics.maxServiceMs, Date.now() - started); }
    };
})();
