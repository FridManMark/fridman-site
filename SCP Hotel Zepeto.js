/* FridMan: measured FPS + adjacent 30/45/60/90/120 target-FPS button for the user's Unity/ZEPETO session.
 * Standalone Frida JavaScript: no global Il2Cpp/Java or external libraries required.
 * Target script: index. Reversible render policies, five-step FPS cap and measured FPS counter.
 * No direct progress/network writes, memory scans, global-quality changes or app restarts.
 * Objective bot: START/STOP, guarded auto, permitted key data, SDK movement and owned exit collision pairs; server remains authoritative.
 * Never destroys/deactivates original gameplay objects; only owned sandbox copies are stripped/removed.
 * LOCAL monster copy: no HuntNet calls, server damage, ownership changes or rewards.
 * Classes/signatures checked against moy_sborka_4.35.000 (user-provided dump).
 * Unity work runs ONLY from EventSystem.Update, on the game's own Unity thread.
 * FPS is delta(Time.frameCount) / delta(Time.realtimeSinceStartupAsDouble).
 * Native runtime_invoke marshals structs by reference; no guessed method RVAs.
 * Runtime deployment/behaviour must still be verified on the actual device.
 */
(function () {
    'use strict';
    const KEY = '__fridmanFpsToggle';
    const ROOT_NAME = 'FridMan.FPS.Toggle.20261120';
    const TAG = '[FMFPS BOTSMART6B] ';
    const SELF_TEST = false;
    const FPS_STEPS = [30, 45, 60, 90, 120];
    if (globalThis[KEY] && globalThis[KEY].installed && !globalThis[KEY].error) {
        console.log(TAG + 'Already installed in this payload; no duplicate created.');
        return;
    }
    const state = globalThis[KEY] = {
        installed: true, ready: false, enabled: false, fps: null,
        frameCount: null, samples: 0, ticks: 0, toggles: 0, buttonPressEvents: 0,
        render: null, selfTest: 'not-started', error: null, disposeRequested: false,
        limitTarget: null, limitObserved: null, vSyncObserved: null, limitEnabled: false,
        limitOriginal: null, limitChanges: 0, limitPressEvents: 0, limitCorrections: 0,
        limitRender: null, limitSelfTest: 'not-started',
        dispose: function () { this.disposeRequested = true; }
    };
    function log(message) { console.log(TAG + message); }
    function fail(error) {
        state.error = String(error && error.stack ? error.stack : error);
        log('ERROR ' + state.error);
    }
    log('Initializing measured FPS and 30/45/60/90/120 target-FPS controls; waiting for Unity Update.');
    // Minimal, local metadata adapter. Does not require frida-il2cpp-bridge.
    // Uses IL2CPP's exported metadata/runtime API, never dump RVAs.
    function nativeMetadataAdapter() {
        const lib = Process.getModuleByName('libil2cpp.so');
        const zero = ptr(0);
        function bind(name, result, parameters) {
            let address;
            if (typeof lib.getExportByName === 'function') address = lib.getExportByName(name);
            else address = Module.findExportByName('libil2cpp.so', name);
            if (!address || address.isNull()) throw new Error('Missing native runtime export: ' + name);
            return new NativeFunction(address, result, parameters);
        }
        const api = {
            domain: bind('il2cpp_domain_get', 'pointer', []),
            assemblies: bind('il2cpp_domain_get_assemblies', 'pointer', ['pointer', 'pointer']),
            image: bind('il2cpp_assembly_get_image', 'pointer', ['pointer']),
            imageName: bind('il2cpp_image_get_name', 'pointer', ['pointer']),
            klass: bind('il2cpp_class_from_name', 'pointer', ['pointer', 'pointer', 'pointer']),
            className: bind('il2cpp_class_get_name', 'pointer', ['pointer']),
            parent: bind('il2cpp_class_get_parent', 'pointer', ['pointer']),
            methods: bind('il2cpp_class_get_methods', 'pointer', ['pointer', 'pointer']),
            methodName: bind('il2cpp_method_get_name', 'pointer', ['pointer']),
            parameterCount: bind('il2cpp_method_get_param_count', 'uint', ['pointer']),
            parameter: bind('il2cpp_method_get_param', 'pointer', ['pointer', 'uint']),
            typeName: bind('il2cpp_type_get_name', 'pointer', ['pointer']),
            classType: bind('il2cpp_class_get_type', 'pointer', ['pointer']),
            typeObject: bind('il2cpp_type_get_object', 'pointer', ['pointer']),
            objectClass: bind('il2cpp_object_get_class', 'pointer', ['pointer']),
            objectNew: bind('il2cpp_object_new', 'pointer', ['pointer']),
            stringNew: bind('il2cpp_string_new', 'pointer', ['pointer']),
            threadCurrent: bind('il2cpp_thread_current', 'pointer', []),
            threadAttach: bind('il2cpp_thread_attach', 'pointer', ['pointer']),
            threadDetach: bind('il2cpp_thread_detach', 'void', ['pointer']),
            free: bind('il2cpp_free', 'void', ['pointer'])
        };
        const classes = new Map();
        function normalized(name) { return name.replace(/^(?:class|struct|enum|valuetype)\s+/, '').replace(/[+/]/g, '.'); }
        function typeName(type) {
            const p = api.typeName(type);
            if (p.isNull()) throw new Error('Null runtime type name');
            try { return p.readUtf8String(); } finally { api.free(p); }
        }
        function ManagedObject(p) { this.handle = p; }
        Object.defineProperty(ManagedObject.prototype, 'class', { get: function () {
            if (this.handle.isNull()) throw new Error('Cannot inspect null managed object');
            return wrapClass(api.objectClass(this.handle));
        }});
        function NativeMethod(p, declaring) {
            this.handle = p; this.class = declaring;
            this.name = api.methodName(p).readUtf8String();
            const count = api.parameterCount(p);
            if (count > 64) throw new Error('Unexpected managed parameter count');
            this.parameters = [];
            for (let n = 0; n < count; n++) this.parameters.push({ type: { name: typeName(api.parameter(p, n)) } });
        }
        Object.defineProperty(NativeMethod.prototype, 'virtualAddress', { get: function () {
            // MethodInfo starts with methodPointer in the supported IL2CPP ABI.
            // Validate the real metadata-derived pointer before installing a hook.
            const address = this.handle.readPointer();
            const range = address.isNull() ? null : Process.findRangeByAddress(address);
            if (!range || range.protection.indexOf('x') < 0) throw new Error('Non-executable runtime method: ' + this.class.name + '.' + this.name);
            return address;
        }});
        NativeMethod.prototype.overload = function () {
            const requested = Array.prototype.slice.call(arguments);
            return findMethod(this.class, this.name, requested.length, requested);
        };
        function findMethod(start, name, count, requested) {
            let c = start;
            while (c) {
                const iterator = Memory.alloc(Process.pointerSize).writePointer(zero);
                let p;
                while (!(p = api.methods(c.handle, iterator)).isNull()) {
                    if (api.parameterCount(p) !== count || api.methodName(p).readUtf8String() !== name) continue;
                    const candidate = new NativeMethod(p, c);
                    if (!requested || candidate.parameters.every(function (v, i) { return normalized(v.type.name) === normalized(requested[i]); })) return candidate;
                }
                const parent = api.parent(c.handle);
                c = parent.isNull() ? null : wrapClass(parent);
            }
            throw new Error('Runtime method not found: ' + start.name + '.' + name + '(' + (requested || [count]).join(',') + ')');
        }
        function wrapClass(p) {
            if (!p || p.isNull()) throw new Error('Null runtime class');
            const key = p.toString();
            if (classes.has(key)) return classes.get(key);
            const c = {
                handle: p,
                name: api.className(p).readUtf8String(),
                alloc: function () {
                    const object = api.objectNew(p);
                    if (object.isNull()) throw new Error('Managed allocation failed: ' + this.name);
                    return new ManagedObject(object);
                },
                method: function (name, count) { return findMethod(this, name, count); }
            };
            Object.defineProperty(c, 'type', { get: function () { return { object: new ManagedObject(api.typeObject(api.classType(p))) }; } });
            classes.set(key, c);
            return c;
        }
        const domain = api.domain();
        if (domain.isNull()) throw new Error('Unity IL2CPP domain is not ready');
        const images = new Map();
        function assembly(name) {
            if (!images.size) {
                const size = Memory.alloc(Process.pointerSize);
                if (Process.pointerSize === 8) size.writeU64(0); else size.writeU32(0);
                const array = api.assemblies(domain, size);
                const length = Process.pointerSize === 8 ? size.readU64().toNumber() : size.readU32();
                if (array.isNull() || length < 1 || length > 4096) throw new Error('Invalid or uninitialized assembly list');
                for (let i = 0; i < length; i++) {
                    const image = api.image(array.add(i * Process.pointerSize).readPointer());
                    const imageName = api.imageName(image).readUtf8String().replace(/\.dll$/i, '');
                    images.set(imageName, image);
                }
            }
            const image = images.get(name);
            if (!image) throw new Error('Assembly absent at runtime: ' + name);
            return { image: { class: function (fullName) {
                const split = fullName.lastIndexOf('.');
                const namespace = split < 0 ? '' : fullName.slice(0, split);
                const simple = split < 0 ? fullName : fullName.slice(split + 1);
                const klass = api.klass(image, Memory.allocUtf8String(namespace), Memory.allocUtf8String(simple));
                if (klass.isNull()) throw new Error('Class absent at runtime: ' + fullName);
                return wrapClass(klass);
            }}};
        }
        return {
            Object: ManagedObject,
            string: function (value) {
                const p = api.stringNew(Memory.allocUtf8String(String(value)));
                if (p.isNull()) throw new Error('Managed string allocation failed');
                return new ManagedObject(p);
            },
            domain: { assembly: assembly },
            perform: function (callback) {
                let attached = zero;
                try {
                    if (api.threadCurrent().isNull()) {
                        attached = api.threadAttach(domain);
                        if (attached.isNull()) throw new Error('Could not attach diagnostic thread to IL2CPP');
                    }
                    callback();
                } catch (error) { fail(error); state.installed = false; }
                finally { if (!attached.isNull()) api.threadDetach(attached); }
            }
        };
    }

    let Runtime;
    try {
        Runtime = nativeMetadataAdapter();
        log('NATIVE_RUNTIME ' + JSON.stringify({ frida: Frida.version, arch: Process.arch, externalBridgeRequired: false }));
    } catch (error) { fail(error); state.installed = false; return; }
    Runtime.perform(function () {
        try {
            function cls(assembly, name) { return Runtime.domain.assembly(assembly).image.class(name); }
            const Core = 'UnityEngine.CoreModule', UI = 'UnityEngine.UI';
            const C = {
                GameObject: cls(Core, 'UnityEngine.GameObject'),
                Object: cls(Core, 'UnityEngine.Object'),
                Component: cls(Core, 'UnityEngine.Component'),
                Behaviour: cls(Core, 'UnityEngine.Behaviour'),
                Transform: cls(Core, 'UnityEngine.Transform'),
                Rect: cls(Core, 'UnityEngine.RectTransform'),
                Time: cls(Core, 'UnityEngine.Time'),
                Application: cls(Core, 'UnityEngine.Application'),
                Quality: cls(Core, 'UnityEngine.QualitySettings'),
                OnDemand: cls(Core, 'UnityEngine.Rendering.OnDemandRendering'),
                Screen: cls(Core, 'UnityEngine.Screen'),
                Resolution: cls(Core, 'UnityEngine.Resolution'),
                NativeFramework: cls('zepeto-unity-sdk', 'Plugins.NativeRenderer.NativeUnityFramework'),
                Resources: cls(Core, 'UnityEngine.Resources'),
                Canvas: cls('UnityEngine.UIModule', 'UnityEngine.Canvas'),
                Renderer: cls('UnityEngine.UIModule', 'UnityEngine.CanvasRenderer'),
                Font: cls('UnityEngine.TextRenderingModule', 'UnityEngine.Font'),
                TextGenerator: cls('UnityEngine.TextRenderingModule', 'UnityEngine.TextGenerator'),
                Text: cls(UI, 'UnityEngine.UI.Text'), Image: cls(UI, 'UnityEngine.UI.Image'),
                Graphic: cls(UI, 'UnityEngine.UI.Graphic'), Button: cls(UI, 'UnityEngine.UI.Button'),
                Scaler: cls(UI, 'UnityEngine.UI.CanvasScaler'),
                Raycaster: cls(UI, 'UnityEngine.UI.GraphicRaycaster'),
                EventSystem: cls(UI, 'UnityEngine.EventSystems.EventSystem'),
                Array: cls('mscorlib', 'System.Array'),
                Camera: cls(Core, 'UnityEngine.Camera'),
                WorldRenderer: cls(Core, 'UnityEngine.Renderer'),
                MeshRenderer: cls(Core, 'UnityEngine.MeshRenderer'),
                SkinRenderer: cls(Core, 'UnityEngine.SkinnedMeshRenderer'),
                LODGroup: cls(Core, 'UnityEngine.LODGroup'),
                Bounds: cls(Core, 'UnityEngine.Bounds'),
                LayerMask: cls(Core, 'UnityEngine.LayerMask'),
                FrameTiming: cls(Core, 'UnityEngine.FrameTiming'),
                TimingManager: cls(Core, 'UnityEngine.FrameTimingManager'),
                Animator: cls('UnityEngine.AnimationModule', 'UnityEngine.Animator'),
                Rigidbody: cls('UnityEngine.PhysicsModule', 'UnityEngine.Rigidbody'),
                Scene: cls(Core, 'UnityEngine.SceneManagement.Scene'),
                SceneManager: cls(Core, 'UnityEngine.SceneManagement.SceneManager'),
                MonComponent: cls('ZEPETO.Script','ZEPETO.Script.ZepetoScriptBehaviourComponent'),
                MonInstance: cls('ZEPETO.Script','ZEPETO.Script.ZepetoScriptInstance'),
                MonAsset: cls('ZEPETO.Script','ZEPETO.Script.JavascriptAsset'),
                MpMono: cls('UnityEngine.CoreModule','UnityEngine.MonoBehaviour'),
                MpCC: cls('UnityEngine.PhysicsModule','UnityEngine.CharacterController'),
                MpCollider: cls('UnityEngine.PhysicsModule','UnityEngine.Collider'),
                MpPhysics: cls('UnityEngine.PhysicsModule','UnityEngine.Physics'),
                MpAudio: cls('UnityEngine.AudioModule','UnityEngine.AudioSource'),
                MpZCam: cls('ZEPETO.Character.Controller','ZEPETO.Character.Controller.ZepetoCamera'),
                MpPlayers: cls('ZEPETO.Character.Controller','ZEPETO.Character.Controller.ZepetoPlayers'),
                MpLocal: cls('ZEPETO.Character.Controller','ZEPETO.Character.Controller.LocalPlayer'),
                MpPlayer: cls('ZEPETO.Character.Controller','ZEPETO.Character.Controller.ZepetoPlayer'),
                MpAnimController: cls('UnityEngine.AnimationModule','UnityEngine.RuntimeAnimatorController'),
                MpAnimInfo: cls('UnityEngine.AnimationModule','UnityEngine.AnimatorStateInfo'),
                MpSelectable: cls('UnityEngine.UI','UnityEngine.UI.Selectable'),
                MpStateBehaviour: cls('UnityEngine.AnimationModule','UnityEngine.StateMachineBehaviour'),
                DmContext: cls('ZEPETO.Script','ZEPETO.Script.ZepetoScriptContext'),
                DmEnvironment: cls('ZEPETO.Script','Puerts.JsEnv')
            };
            function method(c, name, types) {
                types = types || [];
                function normalized(s) { return s.replace(/^(?:class|struct|enum|valuetype)\s+/, '').replace(/[+/]/g, '.'); }
                let m = c.method(name, types.length);
                function matches(candidate) {
                    const parameters = candidate.parameters;
                    return parameters.length === types.length && parameters.every(function (p, i) {
                        return normalized(p.type.name) === normalized(types[i]);
                    });
                }
                if (!matches(m)) m = m.overload.apply(m, types);
                if (!matches(m)) throw new Error('Unexpected runtime signature: ' + c.name + '.' + name);
                return m;
            }
            const lib = Process.getModuleByName('libil2cpp.so');
            function exp(name) {
                if (typeof lib.getExportByName === 'function') return lib.getExportByName(name);
                const p = Module.findExportByName('libil2cpp.so', name);
                if (!p) throw new Error('Missing IL2CPP export: ' + name);
                return p;
            }
            const invokeNative = new NativeFunction(exp('il2cpp_runtime_invoke'), 'pointer', ['pointer', 'pointer', 'pointer', 'pointer']);
            const unbox = new NativeFunction(exp('il2cpp_object_unbox'), 'pointer', ['pointer']);
            const newHandle = new NativeFunction(exp('il2cpp_gchandle_new'), 'uint', ['pointer', 'int']);
            const freeHandle = new NativeFunction(exp('il2cpp_gchandle_free'), 'void', ['uint']);
            const arrayNew = new NativeFunction(exp('il2cpp_array_new'), 'pointer', ['pointer', Process.pointerSize === 8 ? 'ulong' : 'uint']);
            const fieldFromName = new NativeFunction(exp('il2cpp_class_get_field_from_name'), 'pointer', ['pointer', 'pointer']);
            const fieldGetValue = new NativeFunction(exp('il2cpp_field_get_value'), 'void', ['pointer', 'pointer', 'pointer']);
            const fieldSetValue = new NativeFunction(exp('il2cpp_field_set_value'), 'void', ['pointer', 'pointer', 'pointer']);
            const stringLength = new NativeFunction(exp('il2cpp_string_length'), 'int', ['pointer']);
            const stringChars = new NativeFunction(exp('il2cpp_string_chars'), 'pointer', ['pointer']);
            function managedString(p, maximum) {
                const size = stringLength(p);
                if (size < 0 || size > (maximum || 512)) throw new Error('Unexpected diagnostic string length');
                return stringChars(p).readUtf16String(size);
            }
            const pins = [], listeners = [];
            const NULL = ptr(0);
            function handle(value) { return !value ? NULL : value.handle || value; }
            function keep(value) {
                if (!value || handle(value).isNull()) throw new Error('Cannot retain null Unity object');
                pins.push(newHandle(handle(value), 1));
                return value;
            }
            function str(value) {
                const p = Runtime.string(String(value)).handle;
                return { pointer: p, temporaryRoot: newHandle(p, 1) };
            }
            function int(value) { return Memory.alloc(4).writeS32(value); }
            function bool(value) { return Memory.alloc(1).writeU8(value ? 1 : 0); }
            function float(value) { return Memory.alloc(4).writeFloat(value); }
            function vec(x, y) { const p = Memory.alloc(8); p.writeFloat(x); p.add(4).writeFloat(y); return p; }
            function color(r, g, b, a) {
                const p = Memory.alloc(16);
                [r, g, b, a].forEach(function (v, i) { p.add(4 * i).writeFloat(v); });
                return p;
            }
            function call(m, receiver, args, returns) {
                args = args || [];
                const pp = args.length ? Memory.alloc(Process.pointerSize * args.length) : NULL;
                args.forEach(function (v, i) { pp.add(i * Process.pointerSize).writePointer(v.pointer || handle(v)); });
                const error = Memory.alloc(Process.pointerSize).writePointer(NULL);
                try {
                    const result = invokeNative(m.handle, handle(receiver), pp, error);
                    if (!error.readPointer().isNull()) {
                        const exception = new Runtime.Object(error.readPointer());
                        throw new Error(m.class.name + '.' + m.name + ': ' + exception.class.name);
                    }
                    if (returns === 'void') return;
                    if (returns === 'int') return unbox(result).readS32();
                    if (returns === 'bool') return !!unbox(result).readU8();
                    if (returns === 'double') return unbox(result).readDouble();
                    if (returns === 'float') return unbox(result).readFloat();
                    if (returns === 'vec3') {
                        const data = unbox(result);
                        return { x: data.readFloat(), y: data.add(4).readFloat(), z: data.add(8).readFloat() };
                    }
                    return result.isNull() ? null : new Runtime.Object(result);
                } finally {
                    args.forEach(function (v) { if (v.temporaryRoot) freeHandle(v.temporaryRoot); });
                }
            }
            const M = {
                ctor: method(C.GameObject, '.ctor', ['System.String']),
                add: method(C.GameObject, 'AddComponent', ['System.Type']),
                find: method(C.GameObject, 'Find', ['System.String']),
                active: method(C.GameObject, 'SetActive', ['System.Boolean']),
                activeSelf: method(C.GameObject, 'get_activeSelf'),
                activeHierarchy: method(C.GameObject, 'get_activeInHierarchy'),
                transform: method(C.GameObject, 'get_transform'),
                parent: method(C.Transform, 'SetParent', ['UnityEngine.Transform', 'System.Boolean']),
                anchorMin: method(C.Rect, 'set_anchorMin', ['UnityEngine.Vector2']),
                anchorMax: method(C.Rect, 'set_anchorMax', ['UnityEngine.Vector2']),
                pivot: method(C.Rect, 'set_pivot', ['UnityEngine.Vector2']),
                position: method(C.Rect, 'set_anchoredPosition', ['UnityEngine.Vector2']),
                size: method(C.Rect, 'set_sizeDelta', ['UnityEngine.Vector2']),
                rect: method(C.Rect, 'get_rect'),
                renderMode: method(C.Canvas, 'set_renderMode', ['UnityEngine.RenderMode']),
                sorting: method(C.Canvas, 'set_sortingOrder', ['System.Int32']),
                force: method(C.Canvas, 'ForceUpdateCanvases'),
                enabled: method(C.Behaviour, 'get_isActiveAndEnabled'),
                scaleMode: method(C.Scaler, 'set_uiScaleMode', ['UnityEngine.UI.CanvasScaler.ScaleMode']),
                reference: method(C.Scaler, 'set_referenceResolution', ['UnityEngine.Vector2']),
                match: method(C.Scaler, 'set_matchWidthOrHeight', ['System.Single']),
                font: method(C.Text, 'set_font', ['UnityEngine.Font']),
                text: method(C.Text, 'set_text', ['System.String']),
                fontSize: method(C.Text, 'set_fontSize', ['System.Int32']),
                alignment: method(C.Text, 'set_alignment', ['UnityEngine.TextAnchor']),
                raycast: method(C.Graphic, 'set_raycastTarget', ['System.Boolean']),
                color: method(C.Graphic, 'set_color', ['UnityEngine.Color']),
                renderer: method(C.Graphic, 'get_canvasRenderer'),
                cull: method(C.Renderer, 'get_cull'),
                generator: method(C.Text, 'get_cachedTextGenerator'),
                vertexCount: method(C.TextGenerator, 'get_vertexCount'),
                fontResource: method(C.Resources, 'GetBuiltinResource', ['System.Type', 'System.String']),
                persistent: method(C.Object, 'DontDestroyOnLoad', ['UnityEngine.Object']),
                destroy: method(C.Object, 'Destroy', ['UnityEngine.Object']),
                frame: method(C.Time, 'get_frameCount'),
                time: method(C.Time, 'get_realtimeSinceStartupAsDouble'),
                getTarget: method(C.Application, 'get_targetFrameRate'),
                setTarget: method(C.Application, 'set_targetFrameRate', ['System.Int32']),
                getVSync: method(C.Quality, 'get_vSyncCount'),
                setVSync: method(C.Quality, 'set_vSyncCount', ['System.Int32']),
                focused: method(C.Application, 'get_isFocused'),
                getRenderInterval: method(C.OnDemand, 'get_renderFrameInterval'),
                setRenderInterval: method(C.OnDemand, 'set_renderFrameInterval', ['System.Int32']),
                effectiveRate: method(C.OnDemand, 'get_effectiveRenderFrameRate'),
                getHostTarget: method(C.NativeFramework, 'GetTargetFrameRate'),
                setHostTarget: method(C.NativeFramework, 'SetTargetFrameRate', ['System.Int32']),
                recommend: method(C.NativeFramework, 'RecommendFrameRate'),
                resolution: method(C.Screen, 'get_currentResolution'),
                refreshRate: method(C.Resolution, 'get_refreshRate'),
                update: method(C.EventSystem, 'Update'),
                press: method(C.Button, 'Press'),
                findByType: method(C.Object, 'FindObjectsByType', ['System.Type', 'UnityEngine.FindObjectsSortMode']),
                exists: method(C.Object, 'op_Implicit', ['UnityEngine.Object']),
                arrayLength: method(C.Array, 'get_Length'),
                arrayGet: method(C.Array, 'GetValue', ['System.Int32']),
                componentGO: method(C.Component, 'get_gameObject'),
                componentTransform: method(C.Component, 'get_transform'),
                worldPosition: method(C.Transform, 'get_position'),
                goLayer: method(C.GameObject, 'get_layer'),
                goStatic: method(C.GameObject, 'get_isStatic'),
                layerName: method(C.LayerMask, 'LayerToName', ['System.Int32']),
                mainCamera: method(C.Camera, 'get_main'),
                cameraCount: method(C.Camera, 'get_allCamerasCount'),
                cameraOrtho: method(C.Camera, 'get_orthographic'),
                cameraOcclusion: method(C.Camera, 'get_useOcclusionCulling'),
                cameraNear: method(C.Camera, 'get_nearClipPlane'),
                cameraFar: method(C.Camera, 'get_farClipPlane'),
                cameraFov: method(C.Camera, 'get_fieldOfView'),
                cameraMask: method(C.Camera, 'get_cullingMask'),
                rendererBounds: method(C.WorldRenderer, 'get_bounds'),
                rendererVisible: method(C.WorldRenderer, 'get_isVisible'),
                shadowMode: method(C.WorldRenderer, 'get_shadowCastingMode'),
                boundsCenter: method(C.Bounds, 'get_center'),
                boundsExtents: method(C.Bounds, 'get_extents'),
                lodCount: method(C.LODGroup, 'get_lodCount'),
                skinOffscreen: method(C.SkinRenderer, 'get_updateWhenOffscreen'),
                qualityLevel: method(C.Quality, 'GetQualityLevel'),
                qualityNames: method(C.Quality, 'get_names'),
                shadowDistance: method(C.Quality, 'get_shadowDistance'),
                lodBias: method(C.Quality, 'get_lodBias'),
                maximumLOD: method(C.Quality, 'get_maximumLODLevel'),
                timingFeature: method(C.TimingManager, 'IsFeatureEnabled'),
                captureTiming: method(C.TimingManager, 'CaptureFrameTimings'),
                latestTiming: method(C.TimingManager, 'GetLatestTimings', ['System.UInt32', 'UnityEngine.FrameTiming[]']),
                objectID: method(C.Object, 'GetInstanceID'),
                objectFromID: method(C.Object, 'FindObjectFromInstanceID', ['System.Int32']),
                getComponent: method(C.GameObject, 'GetComponent', ['System.Type']),
                parentComponent: method(C.Component, 'GetComponentInParent', ['System.Type']),
                behaviourEnabled: method(C.Behaviour, 'set_enabled', ['System.Boolean']),
                textRead: method(C.Text, 'get_text'),
                allCameras: method(C.Camera, 'get_allCameras'),
                cameraPixelHeight: method(C.Camera, 'get_pixelHeight'),
                cameraOrthoSize: method(C.Camera, 'get_orthographicSize'),
                setCameraOcclusion: method(C.Camera, 'set_useOcclusionCulling', ['System.Boolean']),
                worldForward: method(C.Transform, 'get_forward'),
                rendererEnabled: method(C.WorldRenderer, 'get_enabled'),
                renderOff: method(C.WorldRenderer, 'get_forceRenderingOff'),
                setRenderOff: method(C.WorldRenderer, 'set_forceRenderingOff', ['System.Boolean']),
                setShadowMode: method(C.WorldRenderer, 'set_shadowCastingMode', ['UnityEngine.Rendering.ShadowCastingMode']),
                receiveShadow: method(C.WorldRenderer, 'get_receiveShadows'),
                setReceiveShadow: method(C.WorldRenderer, 'set_receiveShadows', ['System.Boolean']),
                skinQuality: method(C.SkinRenderer, 'get_quality'),
                setSkinQuality: method(C.SkinRenderer, 'set_quality', ['UnityEngine.SkinQuality']),
                setSkinOffscreen: method(C.SkinRenderer, 'set_updateWhenOffscreen', ['System.Boolean']),
                lodSize: method(C.LODGroup, 'get_size'),
                setLODSize: method(C.LODGroup, 'set_size', ['System.Single']),
                lodEnabled: method(C.LODGroup, 'get_enabled'),
                lodWorldPoint: method(C.LODGroup, 'get_worldReferencePoint'),
                globalSkinWeights: method(C.Quality, 'get_skinWeights'),
                activeScene: method(C.SceneManager, 'GetActiveScene'),
                sceneHandle: method(C.Scene, 'get_handle'),
                sceneCount: method(C.SceneManager, 'get_sceneCount'),
                monName: method(C.Object,'get_name'),
                monScriptName: method(C.MonInstance,'get_Name'),
                monScriptAsset: method(C.MonInstance,'get_Script'),
                monAllAssets: method(C.Resources,'FindObjectsOfTypeAll',['System.Type']),
                mpChildren: method(C.GameObject,'GetComponentsInChildren',['System.Type','System.Boolean']),
                mpInstantiate: method(C.Object,'Instantiate',['UnityEngine.Object','UnityEngine.Transform','System.Boolean']),
                mpChildOf: method(C.Transform,'IsChildOf',['UnityEngine.Transform']),
                mpSetName: method(C.Object,'set_name',['System.String']),
                mpSetLayer: method(C.GameObject,'set_layer',['System.Int32']),
                mpSetPosition: method(C.Transform,'set_position',['UnityEngine.Vector3']),
                mpLocalPosition: method(C.Transform,'set_localPosition',['UnityEngine.Vector3']),
                mpLocalEuler: method(C.Transform,'set_localEulerAngles',['UnityEngine.Vector3']),
                mpSetEuler: method(C.Transform,'set_eulerAngles',['UnityEngine.Vector3']),
                mpPlayers: method(C.MpPlayers,'get_instance'),
                mpLocal: method(C.MpPlayers,'get_LocalPlayer'),
                mpLocalCam: method(C.MpLocal,'get_zepetoCamera'),
                mpLocalPlayer: method(C.MpLocal,'get_zepetoPlayer'),
                mpCharacter: method(C.MpPlayer,'get_character'),
                mpFollow: method(C.MpZCam,'get_FollowTarget'),
                mpSetFollow: method(C.MpZCam,'SetFollowTarget',['UnityEngine.Transform','UnityEngine.Transform']),
                mpUnityCamera: method(C.MpZCam,'get_camera'),
                mpColliderEnabled: method(C.MpCollider,'set_enabled',['System.Boolean']),
                mpHeight: method(C.MpCC,'set_height',['System.Single']),
                mpRadius: method(C.MpCC,'set_radius',['System.Single']),
                mpCenter: method(C.MpCC,'set_center',['UnityEngine.Vector3']),
                mpStep: method(C.MpCC,'set_stepOffset',['System.Single']),
                mpSlope: method(C.MpCC,'set_slopeLimit',['System.Single']),
                mpGrounded: method(C.MpCC,'get_isGrounded'),
                mpMove: method(C.MpCC,'Move',['UnityEngine.Vector3']),
                mpIgnoreCollision: method(C.MpPhysics,'IgnoreCollision',['UnityEngine.Collider','UnityEngine.Collider','System.Boolean']),
                mpRootMotion: method(C.Animator,'set_applyRootMotion',['System.Boolean']),
                mpAnimBehaviours: method(C.Animator,'InternalGetBehaviours',['System.Type']),
                mpFireEvents: method(C.Animator,'set_fireEvents',['System.Boolean']),
                mpAnimSpeed: method(C.Animator,'set_speed',['System.Single']),
                mpAnimCulling: method(C.Animator,'set_cullingMode',['UnityEngine.AnimatorCullingMode']),
                mpIsFollow: method(C.MpZCam,'get_isFollow'),
                mpAnimReady: method(C.Animator,'get_isInitialized'),
                mpAnimController: method(C.Animator,'get_runtimeAnimatorController'),
                mpClips: method(C.MpAnimController,'get_animationClips'),
                mpHash: method(C.Animator,'StringToHash',['System.String']),
                mpHasState: method(C.Animator,'HasState',['System.Int32','System.Int32']),
                mpPlay: method(C.Animator,'Play',['System.String','System.Int32','System.Single']),
                mpAnimInfo: method(C.Animator,'GetCurrentAnimatorStateInfo',['System.Int32']),
                mpAnimShort: method(C.MpAnimInfo,'get_shortNameHash'),
                mpAnimFull: method(C.MpAnimInfo,'get_fullPathHash'),
                mpAnimTime: method(C.MpAnimInfo,'get_normalizedTime'),
                mpPointerDown: method(C.MpSelectable,'OnPointerDown',['UnityEngine.EventSystems.PointerEventData']),
                mpPointerUp: method(C.MpSelectable,'OnPointerUp',['UnityEngine.EventSystems.PointerEventData']),
                dmScriptInvoke: method(C.MonComponent,'Invoke',['System.String']),
                dmFindChild: method(C.Transform,'Find',['System.String']),
                dmContextAlive: method(C.DmContext,'get_isAlive'),
                dmEnvironment: method(C.DmContext,'get_Environment'),
                dmEval: method(C.DmEnvironment,'Eval',['System.String','System.String'])
            };
            // Reversible, budgeted rendering policy. No scene GameObject is
            // destroyed/deactivated; no scripts, physics or animations are stopped.
            const OPT_JOURNAL = 'FridMan.SmartRender.Undo.20261120';
            const opt = state.optimizer = {
                // Repeated OFF/ON/OFF trials did not prove a gain. Keep this optional.
                wanted: false, enabled: false, phase: 'recovering', ready: false,
                error: null, entries: [], roots: [], scanRoots: [], scans: [], scan: 0,
                camera: null, cameraID: null, view: null, scene: null,
                nextView: 0, nextScene: 0, nextPolicy: 0, nextStats: 0,
                meshCursor: 0, skinCursor: 0, plans: [], journalDirty: false,
                journalGO: null, journalText: null, recovering: null, recoveryIndex: 0,
                writes: 0, restores: 0, skippedExternal: 0, movingMeshesSkipped: 0,
                meshesRegistered: 0, skinsRegistered: 0, lodsRegistered: 0,
                inputEvents: 0, benchmark: 'disabled', benchmarkSamples: [],
                baseline: [], optimized: [], benchmarkAt: 0, benchmarkOwnedCap: false,
                benchmarkStartView: null, interacted: false, lastWorkMs: 0, peakWorkMs: 0
            };
            function optPin(value, scanOnly) {
                if (!value || handle(value).isNull()) return null;
                (scanOnly ? opt.scanRoots : opt.roots).push(newHandle(handle(value), 1));
                return value;
            }
            let optNativeField=null;
            function optNativeIdentity(object) {
                const field=optNativeField||(optNativeField=fieldFromName(C.Object.handle,Memory.allocUtf8String('m_CachedPtr')));
                if (field.isNull()) throw new Error('Native Unity object identity metadata unavailable');
                const buffer = Memory.alloc(Process.pointerSize);
                fieldGetValue(object.handle,field,buffer);
                const native = buffer.readPointer();
                if (native.isNull()) throw new Error('Unity object already destroyed');
                return native.toString();
            }
            function optArrayElement(array, index) { return call(M.arrayGet, array, [int(index)]); }
            function optExists(value) { return !!value && call(M.exists, null, [value], 'bool'); }
            function optDistance(a, b) {
                const x = a.x - b.x, y = a.y - b.y, z = a.z - b.z;
                return Math.sqrt(x*x + y*y + z*z);
            }
            function optSceneHandle() {
                const boxed = call(M.activeScene, null), pin = newHandle(boxed.handle, 1);
                try { return call(M.sceneHandle, unbox(boxed.handle), [], 'int'); }
                finally { freeHandle(pin); }
            }
            function optReadBounds(object) {
                const boxed = call(M.rendererBounds, object), pin = newHandle(boxed.handle, 1);
                try {
                    const center = call(M.boundsCenter, unbox(boxed.handle), [], 'vec3');
                    const e = call(M.boundsExtents, unbox(boxed.handle), [], 'vec3');
                    return { center: center, radius: Math.sqrt(e.x*e.x + e.y*e.y + e.z*e.z) };
                } finally { freeHandle(pin); }
            }
            function optChooseCamera() {
                const all = call(M.allCameras, null);
                if (!all) return null;
                const pin = newHandle(all.handle, 1);
                let best = null, score = -1;
                try {
                    const count = Math.min(32, call(M.arrayLength, all, [], 'int'));
                    for (let i = 0; i < count; i++) {
                        const camera = optArrayElement(all, i);
                        if (!optExists(camera) || !call(M.enabled, camera, [], 'bool')) continue;
                        const mask = call(M.cameraMask, camera, [], 'int');
                        if (!mask || (mask & ~(1 << 5)) === 0) continue; // not an empty/UI-only camera
                        const ortho = call(M.cameraOrtho, camera, [], 'bool');
                        const candidate = (ortho ? 0 : 100000) + call(M.cameraPixelHeight, camera, [], 'int');
                        if (candidate > score) { best = camera; score = candidate; }
                    }
                    return best ? optPin(best) : null;
                } finally { freeHandle(pin); }
            }
            function optReadView() {
                if (!optExists(opt.camera)) return null;
                const t = call(M.componentTransform, opt.camera);
                return {
                    position: call(M.worldPosition, t, [], 'vec3'), forward: call(M.worldForward, t, [], 'vec3'),
                    ortho: call(M.cameraOrtho, opt.camera, [], 'bool'),
                    orthoSize: call(M.cameraOrthoSize, opt.camera, [], 'float'),
                    fov: call(M.cameraFov, opt.camera, [], 'float'),
                    pixels: call(M.cameraPixelHeight, opt.camera, [], 'int'),
                    mask: call(M.cameraMask, opt.camera, [], 'int')
                };
            }
            const OPT_FIELDS = {
                off: { get: 'renderOff', set: 'setRenderOff', type: 'bool', allowed: [true] },
                cast: { get: 'shadowMode', set: 'setShadowMode', type: 'int', allowed: [0] },
                receive: { get: 'receiveShadow', set: 'setReceiveShadow', type: 'bool', allowed: [false] },
                skin: { get: 'skinQuality', set: 'setSkinQuality', type: 'int', allowed: [1, 2] },
                offscreen: { get: 'skinOffscreen', set: 'setSkinOffscreen', type: 'bool', allowed: [false] },
                lod: { get: 'lodSize', set: 'setLODSize', type: 'float' },
                occlusion: { get: 'cameraOcclusion', set: 'setCameraOcclusion', type: 'bool', allowed: [true] }
            };
            function optSame(a, b) {
                return typeof a === 'number' && typeof b === 'number' ? Math.abs(a-b) <= Math.max(0.00001, Math.abs(b)*0.00001) : a === b;
            }
            function optAllowed(kind, key) {
                const allowed = { mesh: ['off','cast','receive'], skin: ['cast','receive','skin','offscreen'], lod: ['lod'], camera: ['occlusion'] };
                return !!allowed[kind] && allowed[kind].indexOf(key) >= 0;
            }
            function optOwnValue(record, key, current) {
                if (optSame(current, record.original[key])) return true;
                const f = OPT_FIELDS[key];
                if (key === 'lod') return optSame(current, record.original[key]*0.7) || optSame(current, record.original[key]*0.45);
                return f && f.allowed.some(function (value) { return optSame(current, value); });
            }
            function optEncodeJournal() {
                return JSON.stringify({ owner: 'fridman-smart-render-v1', pid: Process.id,
                    records: opt.entries.filter(function (e) { return Object.keys(e.touched).length; }).map(function (e) {
                        return { id: e.id, native: e.native, kind: e.kind, original: e.original, touched: e.touched };
                    }) });
            }
            function optEnsureJournal() {
                if (opt.journalText) return;
                const item = create(OPT_JOURNAL, null);
                opt.journalGO = item.go;
                opt.journalText = add(item.go, C.Text);opt.journalTrusted=true;
                // Active findable root, but no Canvas and a DISABLED Text: never rendered.
                call(M.behaviourEnabled, opt.journalText, [bool(false)], 'void');
                call(M.raycast, opt.journalText, [bool(false)], 'void');
                call(M.persistent, null, [item.go], 'void');
            }
            function optFlushJournal() {
                if (!opt.journalDirty) return;
                optEnsureJournal();
                call(M.text, opt.journalText, [str(optEncodeJournal())], 'void');
                opt.journalDirty = false; // saved BEFORE any corresponding scene setter
            }
            function optRecoverRecord(record) {
                if (!record || !Number.isInteger(record.id) || !/^0x[0-9a-f]+$/i.test(record.native || '') || !record.original || !record.touched) return;
                const expectedClass = { mesh: 'MeshRenderer', skin: 'SkinnedMeshRenderer', lod: 'LODGroup', camera: 'Camera' }[record.kind];
                if (!expectedClass || !Object.keys(record.touched).length) return;
                const object = call(M.objectFromID, null, [int(record.id)]);
                if (!object) return;
                const temporaryRoot=newHandle(object.handle,1);
                try {
                if (!optExists(object) || optNativeIdentity(object) !== record.native || object.class.name !== expectedClass) return;
                for (const key of Object.keys(record.touched)) {
                    if (!optAllowed(record.kind, key)) continue;
                    const f = OPT_FIELDS[key], original = record.original[key];
                    if (f.type === 'bool' ? typeof original !== 'boolean' : !Number.isFinite(original)) continue;
                    if (key === 'lod' && (!(original > 0) || original > 100000)) continue;
                    const value = call(M[f.get], object, [], f.type);
                    if (optSame(value, original) || !optOwnValue(record, key, value)) continue;
                    const arg = f.type === 'bool' ? bool(original) : f.type === 'float' ? float(original) : int(original);
                    call(M[f.set], object, [arg], 'void');
                    if (!optSame(call(M[f.get], object, [], f.type), original)) throw new Error('Undo readback mismatch: ' + key);
                    opt.restores++;
                }
                } finally { freeHandle(temporaryRoot); }
            }
            function optBootRecovery() {
                const previous = call(M.find, null, [str(OPT_JOURNAL)]);
                if (!previous) { opt.recovering = []; return; }
                opt.journalGO = keep(previous);
                opt.journalText = keep(call(M.getComponent, previous, [C.Text.type.object]));
                if (!opt.journalText) throw new Error('Owned undo root has no Text; no scene writes allowed');
                const text = call(M.textRead, opt.journalText);
                const raw = text ? managedString(text.handle, 1000000) : '';
                if (!raw) { opt.recovering = [];opt.journalTrusted=true;return; }
                const data = JSON.parse(raw);
                if (data.owner !== 'fridman-smart-render-v1' || data.pid !== Process.id || !Array.isArray(data.records) || data.records.length > 2000) throw new Error('Unknown undo journal; no scene writes allowed');
                opt.recovering = data.records;opt.journalTrusted=true;
                log('OPT_RECOVERY_START records=' + data.records.length);
            }
            function optRestoreOne(e, audit) {
                if (!Object.keys(e.touched).length) return;
                try {
                    optRecoverRecord(e);
                    if (optExists(e.object) && optNativeIdentity(e.object)===e.native) {
                        for (const key of Object.keys(e.touched)) {
                            const f=OPT_FIELDS[key], current=call(M[f.get],e.object,[],f.type);
                            if (optSame(current,e.original[key])) audit.verifiedFields++;
                            else if(optOwnValue(e,key,current)) audit.failures++;
                        }
                    } else audit.disappearedObjects++;
                    e.last=Object.assign({},e.original);
                } catch (_) { audit.failures++; }
            }
            function optFinishRestore(audit) {
                opt.lastRestoreAudit={verifiedFields:audit.verifiedFields,failures:audit.failures,disappearedObjects:audit.disappearedObjects};
                // The full original journal remains intact throughout incremental undo.
                // Reinjection at ANY intermediate frame can retry the remaining records.
                if (!audit.failures && opt.journalText && opt.journalTrusted) {
                    call(M.text,opt.journalText,[str(JSON.stringify({owner:'fridman-smart-render-v1',pid:Process.id,records:[]}))],'void');
                    opt.entries.forEach(function(e){e.touched={};});
                    opt.journalDirty=false;
                }
                log('OPT_RESTORE '+JSON.stringify({reason:audit.reason,failures:audit.failures,
                    verifiedFields:audit.verifiedFields,disappearedObjects:audit.disappearedObjects,
                    totalRestoredFields:opt.restores,incremental:!!audit.incremental}));
                if(audit.failures)throw new Error('Some renderer fields could not be restored; undo journal retained');
            }
            function optRestoreEntries(reason) {
                // Synchronous path is RESERVED for explicit disposal/error cleanup.
                // Routine scene changes and OPT OFF use optStartRestore instead.
                opt.plans=[];
                const audit={reason:reason,failures:0,verifiedFields:0,disappearedObjects:0};
                for(const e of opt.entries)optRestoreOne(e,audit);
                optFinishRestore(audit);
            }
            function optStartRestore(reason, after) {
                if(opt.restoreJob){if(after==='rescan')opt.restoreJob.after='rescan';return;}
                opt.plans=[];opt.enabled=false;opt.ready=false;opt.phase='restoring';
                opt.restoreJob={reason:reason,after:after||'ready',incremental:true,
                    entries:opt.entries.filter(function(e){return Object.keys(e.touched).length;}),index:0,
                    failures:0,verifiedFields:0,disappearedObjects:0};
                paintOptimization();
            }
            function optContinueRestore() {
                const job=opt.restoreJob,end=Date.now()+2;
                if(!job)return;
                // Native single calls can overrun; this is a bounded batch, not a hard real-time promise.
                for(let n=0;n<8&&job.index<job.entries.length&&Date.now()<=end;n++)optRestoreOne(job.entries[job.index++],job);
                if(job.index<job.entries.length)return;
                optFinishRestore(job);opt.restoreJob=null;
                if(job.after==='rescan'||!opt.wanted) {
                    opt.releaseRoots=opt.roots.concat(opt.scanRoots);opt.roots=[];opt.scanRoots=[];
                    opt.camera=null;opt.entries=[];opt.meshList=[];opt.skinList=[];opt.hiddenCache=[];
                    opt.meshesRegistered=0;opt.skinsRegistered=0;opt.lodsRegistered=0;
                    opt.phase='releasing';opt.ready=false;
                } else {
                    opt.phase='ready';opt.ready=true;
                    optSetEnabled(opt.wanted,'incremental-restore-completed');
                }
                paintOptimization();
            }
            function optContinueRelease() {
                const end=Date.now()+1;
                for(let n=0;n<32&&opt.releaseRoots.length&&Date.now()<=end;n++)freeHandle(opt.releaseRoots.pop());
                if(!opt.releaseRoots.length){
                    opt.releaseRoots=null;opt.phase=opt.wanted?'begin-scan':'disabled';
                    if(opt.phase==='disabled')log('OPT_IDLE '+JSON.stringify(optStats()));
                    paintOptimization();
                }
            }
            function optSetEnabled(value, source) {
                if (opt.error) { opt.wanted=false;paintOptimization();return; }
                opt.wanted = !!value;
                if (!opt.ready) { paintOptimization(); return; }
                if (opt.enabled === opt.wanted) return;
                opt.enabled = opt.wanted;
                if (!opt.enabled) optStartRestore('OPT OFF: ' + source,'ready');
                opt.nextPolicy = 0;
                paintOptimization();
                log('OPT_TOGGLE ' + JSON.stringify({ enabled: opt.enabled, source: source }));
            }
            function optBeginScan() {
                opt.camera = optChooseCamera();
                if (!opt.camera) { opt.phase = 'waiting-for-world-camera'; opt.nextScene = Date.now()+3000; paintOptimization(); return; }
                opt.cameraID = call(M.objectID, opt.camera, [], 'int');
                opt.scene = optSceneHandle(); opt.sceneCount = call(M.sceneCount,null,[],'int'); opt.view = optReadView();
                opt.sceneFingerprint=opt.scene+':'+opt.sceneCount;opt.pendingSceneFingerprint=null;opt.lastScanAt=Date.now();
                opt.globalSkinWeights = Math.min(4, call(M.globalSkinWeights,null,[],'int'));
                if (opt.globalSkinWeights < 1) opt.globalSkinWeights = 4;
                opt.scans = []; opt.scan = 0; opt.entries = [];
                opt.meshList=[];opt.skinList=[];opt.hiddenCache=[];opt.plans=[];
                opt.scanSpecs=[{c:C.MeshRenderer,kind:'mesh',cap:1000},{c:C.SkinRenderer,kind:'skin',cap:160},{c:C.LODGroup,kind:'lod',cap:160}];
                opt.scanSpecIndex=0;
                const cameraOriginal = { occlusion: call(M.cameraOcclusion, opt.camera, [], 'bool') };
                opt.entries.push({ object: opt.camera, id: opt.cameraID, native: optNativeIdentity(opt.camera), kind: 'camera', original: cameraOriginal, last: Object.assign({}, cameraOriginal), touched: {}, blocked: {} });
                opt.phase='preparing-scan';opt.ready=false;opt.enabled=false;paintOptimization();
            }
            function optPrepareScan() {
                // At most ONE Unity-wide enumeration per Update, never three in a burst.
                const spec=opt.scanSpecs[opt.scanSpecIndex++];
                const array=optPin(call(M.findByType,null,[spec.c.type.object,int(0)]),true);
                const count=array?call(M.arrayLength,array,[],'int'):0;
                opt.scans.push({array:array,count:Math.min(count,spec.cap),total:count,kind:spec.kind,index:0});
                if(opt.scanSpecIndex<opt.scanSpecs.length)return;
                opt.phase='scanning';
                log('OPT_SCAN_START '+JSON.stringify({counts:opt.scans.map(function(q){return {kind:q.kind,count:q.total,inspectionLimit:q.count};}),
                    camera:{orthographic:opt.view.ortho,mask:opt.view.mask,pixelHeight:opt.view.pixels},
                    textureResolutionAndGlobalQualityUnchanged:true}));
            }
            function optRegister(object, kind) {
                if (!optExists(object)) return;
                const expected={mesh:'MeshRenderer',skin:'SkinnedMeshRenderer',lod:'LODGroup'}[kind];
                if(object.class.name!==expected)return;
                const go = call(M.componentGO, object);
                if (!go || !call(M.activeHierarchy, go, [], 'bool')) return;
                const layer = call(M.goLayer, go, [], 'int');
                if (layer === 5 || layer === 31 || !(opt.view.mask & (1 << layer))) return;
                let bounds = null, original;
                if (kind === 'lod') {
                    if (call(M.lodCount, object, [], 'int') < 2 || !call(M.lodEnabled, object, [], 'bool')) return;
                    original = { lod: call(M.lodSize, object, [], 'float') };
                    if (!(original.lod > 0)) return;
                    bounds = { center: call(M.lodWorldPoint, object, [], 'vec3'), radius: original.lod/2 };
                } else {
                    if (!call(M.rendererEnabled, object, [], 'bool') || call(M.renderOff, object, [], 'bool')) return;
                    if (kind === 'mesh' && (call(M.parentComponent, object, [C.Animator.type.object]) || call(M.parentComponent, object, [C.Rigidbody.type.object]))) return;
                    bounds = optReadBounds(object);
                    if (!Number.isFinite(bounds.radius) || bounds.radius < 0.01 || (kind === 'mesh' && bounds.radius > 25)) return; // keep sky/buildings/large terrain intact
                    original = { cast: call(M.shadowMode, object, [], 'int'), receive: call(M.receiveShadow, object, [], 'bool') };
                    if (kind === 'mesh') original.off = false;
                    else {
                        original.skin = call(M.skinQuality, object, [], 'int');
                        original.offscreen = call(M.skinOffscreen, object, [], 'bool');
                    }
                }
                const e = { object: optPin(object), id: call(M.objectID, object, [], 'int'), native: optNativeIdentity(object), kind: kind,
                    original: original, last: Object.assign({}, original), touched: {}, blocked: {},
                    bounds: bounds, stableReads: 1, excluded: false, lastBounds: Date.now() };
                opt.entries.push(e);
                if (kind === 'mesh') opt.meshesRegistered++;
                else if (kind === 'skin') opt.skinsRegistered++; else opt.lodsRegistered++;
            }
            function optRefreshBounds(e) {
                if (e.excluded || e.kind === 'camera') return;
                if (!optExists(e.object)) { e.excluded = true; return; }
                try {
                    const bounds = e.kind === 'lod' ? { center: call(M.lodWorldPoint, e.object, [], 'vec3'), radius: e.original.lod/2 } : optReadBounds(e.object);
                    if (e.kind === 'mesh' && optDistance(bounds.center, e.bounds.center) > 0.25) {
                        optRecoverRecord(e); e.last = Object.assign({}, e.original); e.excluded = true; opt.movingMeshesSkipped++;
                    } else e.stableReads++;
                    e.bounds = bounds; e.lastBounds = Date.now();
                } catch (_) {
                    try { optRecoverRecord(e); e.last = Object.assign({},e.original); } catch (_) {}
                    e.excluded = true;
                }
            }
            function optPlan(e, desired) {
                if (e.excluded) return;
                for (const key of Object.keys(desired)) {
                    if (e.blocked[key] || optSame(desired[key], e.last[key])) continue;
                    if (!e.touched[key]) { e.touched[key] = true; opt.journalDirty = true; }
                    opt.plans.push({ entry: e, key: key, value: desired[key] });
                }
            }
            function optProjected(e) {
                const c = e.bounds.center, v = opt.view, p = v.position;
                const dx = c.x-p.x, dy = c.y-p.y, dz = c.z-p.z;
                const distance = Math.sqrt(dx*dx+dy*dy+dz*dz);
                const depth = dx*v.forward.x+dy*v.forward.y+dz*v.forward.z;
                const pixels = v.ortho ? e.bounds.radius * v.pixels/Math.max(0.01, v.orthoSize) : e.bounds.radius*v.pixels/(Math.max(0.1, Math.abs(depth)-e.bounds.radius)*Math.tan(Math.max(5,v.fov)*Math.PI/360));
                return { distance: Math.max(0, distance-e.bounds.radius), pixels: pixels };
            }
            function optBuildPlans() {
                opt.plans = [];
                if (!opt.enabled || !opt.view) return;
                for (const e of opt.entries) {
                    if (e.excluded) continue;
                    const desired = Object.assign({}, e.original);
                    if (e.kind === 'camera') desired.occlusion = true;
                    else {
                        const p = optProjected(e), distance = p.distance, pixels = p.pixels;
                        if (e.kind === 'lod') desired.lod = e.original.lod * (distance > 100 ? 0.45 : distance > 55 ? 0.7 : 1);
                        else {
                            if (distance > (e.last.cast === 0 ? 35 : 45) && e.bounds.radius < 10) desired.cast = 0;
                            if (distance > (e.last.receive === false ? 60 : 80) && pixels < 100) desired.receive = false;
                            if (e.kind === 'mesh') {
                                // Native Unity already culls off-camera objects. Extra
                                // culling is ONLY subpixel/tiny distant non-animated props.
                                const limit = e.last.off ? 5 : 3;
                                desired.off = !e.original.off && e.stableReads >= 2 && distance > (e.last.off ? 80 : 110) && pixels < limit && e.bounds.radius < 5;
                            } else {
                                const base = e.original.skin === 0 ? opt.globalSkinWeights : e.original.skin;
                                if (base >= 2 && distance > 45 && pixels < 220) {
                                    const band = distance > 85 && pixels < 100 ? 1 : 2;
                                    if (band < base) desired.skin = band; // never INCREASE skinning cost from Auto
                                }
                                // Keep Animator/root motion running; only avoid offscreen skin mesh updates.
                                if (e.original.offscreen && distance > 30 && !call(M.rendererVisible, e.object, [], 'bool')) desired.offscreen = false;
                            }
                        }
                    }
                    optPlan(e, desired);
                }
                opt.hiddenCache=opt.meshList.filter(function(e){return e.last.off&&!e.excluded;});
                optFlushJournal();
            }
            function optApplyPlans() {
                const deadline = Date.now()+1;
                for (let n = 0; n < 10 && opt.plans.length && Date.now() <= deadline; n++) {
                    const job = opt.plans.shift(), e = job.entry, key = job.key, f = OPT_FIELDS[key];
                    if (e.excluded || e.blocked[key] || !optExists(e.object)) continue;
                    const current = call(M[f.get], e.object, [], f.type);
                    if (!optSame(current, e.last[key])) { e.blocked[key] = true; opt.skippedExternal++; continue; }
                    const arg = f.type === 'bool' ? bool(job.value) : f.type === 'float' ? float(job.value) : int(job.value);
                    call(M[f.set], e.object, [arg], 'void');
                    if (!optSame(call(M[f.get], e.object, [], f.type), job.value)) throw new Error('Optimization setter readback mismatch: ' + key);
                    e.last[key] = job.value; opt.writes++;
                }
            }
            function optRefreshOne(now) {
                // One bounds refresh per Unity Update, not dozens in one burst.
                // Hidden props and animated skins are prioritized over stationary scenery.
                let chosen=null, urgency=1;
                const candidates=(opt.skinList||[]).concat(opt.hiddenCache||[]);
                for(const e of candidates) {
                    if(e.excluded)continue;
                    const interval=e.kind==='mesh'?350:e.kind==='lod'?1000:500;
                    const score=(now-e.lastBounds)/interval;
                    if(score>urgency){chosen=e;urgency=score;}
                }
                if(!chosen && opt.meshList.length) {
                    const e=opt.meshList[opt.meshCursor++%opt.meshList.length];
                    if(!e.excluded && now-e.lastBounds>(e.stableReads<2?1500:8000))chosen=e;
                }
                if(chosen)optRefreshBounds(chosen);
            }
            function optStats() {
                const stats = { enabled: opt.enabled, phase: opt.phase, meshes: opt.meshesRegistered, skins: opt.skinsRegistered, lodGroups: opt.lodsRegistered,
                    tinyPropsCulled: 0, lowerSkinQuality: 0, farShadowCastersOff: 0, farShadowReceiversOff: 0, existingLODsAdjusted: 0,
                    offscreenSkinUpdatesAvoided: 0, nativeOcclusionEnabled: 0, writes: opt.writes, externalChangesRespected: opt.skippedExternal,
                    movingMeshesExcluded: opt.movingMeshesSkipped, lastWorkMs: opt.lastWorkMs, peakWorkMs: opt.peakWorkMs,
                    medianRecentReadyWorkMs:optMedian(opt.workWindow||[]),peakWorkByPhase:opt.peakWorkByPhase||{},
                    pendingRestoreEntries:opt.restoreJob?opt.restoreJob.entries.length-opt.restoreJob.index:0,
                    measuredFps:state.fps,measurementAgeMs:state.lastSampleAt?Date.now()-state.lastSampleAt:null,
                    gameObjectsDeleted: 0, gameplayScriptsDisabled: 0, textureResolutionAndGlobalQualityUnchanged: true };
                for (const e of opt.entries) {
                    if (e.excluded) continue;
                    if (e.kind === 'mesh' && e.last.off && !e.original.off) stats.tinyPropsCulled++;
                    if ('cast' in e.last && e.last.cast === 0 && e.original.cast !== 0) stats.farShadowCastersOff++;
                    if ('receive' in e.last && !e.last.receive && e.original.receive) stats.farShadowReceiversOff++;
                    if (e.kind === 'skin' && e.last.skin !== e.original.skin) stats.lowerSkinQuality++;
                    if (e.kind === 'skin' && !e.last.offscreen && e.original.offscreen) stats.offscreenSkinUpdatesAvoided++;
                    if (e.kind === 'lod' && !optSame(e.last.lod, e.original.lod)) stats.existingLODsAdjusted++;
                    if (e.kind === 'camera' && e.last.occlusion && !e.original.occlusion) stats.nativeOcclusionEnabled++;
                }
                return stats;
            }
            function optCancelBenchmark(kind) {
                opt.interacted = true;
                if (opt.benchmark === 'passed' || opt.benchmark === 'cancelled-by-user' || opt.benchmark === 'disabled') return;
                if (opt.benchmarkOwnedCap && kind !== 'limit') queueAction('release-limit', 'benchmark-yielded-to-user');
                opt.benchmarkOwnedCap = false; opt.benchmark = 'cancelled-by-user';
                if (kind !== 'optimization') optSetEnabled(opt.benchmarkOriginalWanted === undefined ? opt.wanted : opt.benchmarkOriginalWanted, 'user-took-control');
                log('OPT_BENCHMARK cancelled: actual user input takes priority');
            }
            function optObserveFps(sample) {
                if (opt.benchmark === 'baseline') opt.baseline.push(sample);
                else if (opt.benchmark === 'optimized') opt.optimized.push(sample);
                else if (opt.benchmark === 'baseline-return') opt.baselineReturn.push(sample);
            }
            function optMedian(values) {
                const a = values.slice().sort(function (x,y) { return x-y; });
                if (!a.length) return null;
                return a.length % 2 ? a[(a.length-1)/2] : (a[a.length/2-1]+a[a.length/2])/2;
            }
            function optBenchmarkTick(now) {
                if (!opt.ready || opt.interacted || opt.benchmark === 'passed' || opt.benchmark === 'cancelled-by-user') return;
                if (opt.benchmark === 'waiting-for-scan') {
                    if (state.selfTest === 'failed') { opt.benchmark='skipped'; optSetEnabled(opt.wanted,'acceptance-test-not-completed'); return; }
                    if (state.selfTest !== 'passed') return;
                    opt.benchmarkOriginalWanted=opt.wanted;
                    optSetEnabled(false, 'benchmark-baseline');
                    opt.benchmarkStartView = optReadView();
                    applyTargetFps(90, 'optimization-benchmark'); opt.benchmarkOwnedCap = true;
                    opt.baseline = []; opt.optimized = []; opt.benchmark = 'baseline'; opt.benchmarkAt = now+4000;
                    log('OPT_BENCHMARK baseline started at target90; display mode is NOT forced');
                } else if (opt.benchmark === 'baseline' && now >= opt.benchmarkAt) {
                    optSetEnabled(true, 'benchmark-optimized'); opt.benchmark = 'settling'; opt.benchmarkAt = now+2500;
                } else if (opt.benchmark === 'settling' && now >= opt.benchmarkAt) {
                    resetSampleWindow(); opt.benchmark = 'optimized'; opt.benchmarkAt = now+4000;
                } else if (opt.benchmark === 'optimized' && now >= opt.benchmarkAt) {
                    optSetEnabled(false,'benchmark-rollback-verification');
                    opt.baselineReturn=[];opt.benchmark='waiting-return-restore';
                } else if (opt.benchmark === 'waiting-return-restore') {
                    resetSampleWindow();opt.benchmark='baseline-return';opt.benchmarkAt=now+4000;
                } else if (opt.benchmark === 'baseline-return' && now >= opt.benchmarkAt) {
                    const before=optMedian(opt.baseline), after=optMedian(opt.baselineReturn);
                    const base=optMedian(opt.baseline.concat(opt.baselineReturn)), tuned=optMedian(opt.optimized);
                    const endView=optReadView(), first=opt.benchmarkStartView;
                    const dot=endView.forward.x*first.forward.x+endView.forward.y*first.forward.y+endView.forward.z*first.forward.z;
                    const comparable=optDistance(first.position,endView.position)<2&&dot>0.995&&opt.baseline.length>=6&&opt.optimized.length>=6&&opt.baselineReturn.length>=6;
                    const regression=comparable&&tuned<base*0.88;
                    opt.benchmark='passed';
                    optSetEnabled(regression ? false : opt.benchmarkOriginalWanted,'benchmark-completed-with-verified-rollback');
                    if(opt.benchmarkOwnedCap)releaseLimit('optimization-benchmark-complete');
                    opt.benchmarkOwnedCap=false;
                    log('OPT_BENCHMARK_RESULT '+JSON.stringify({targetDuringComparison:90,
                        baselineBeforeMedianFps:before,baselineAfterMedianFps:after,baselinePooledMedianFps:base,optimizedMedianFps:tuned,
                        baselineSamples:opt.baseline,optimizedSamples:opt.optimized,baselineReturnSamples:opt.baselineReturn,
                        cameraStableForComparison:comparable,undoAudit:opt.lastRestoreAudit,
                        automaticBackoff:regression,causationNotGuaranteed:true,actual120FpsGuaranteed:false,stats:optStats()}));
                }
            }
            function optimizationTick(now) {
                const workStart=Date.now(),workPhase=opt.phase;
                try {
                    if (opt.error) return;
                    if(opt.phase==='disabled'){if(opt.wanted)optBeginScan();return;}
                    if(!opt.wanted&&opt.phase!=='recovering'&&opt.phase!=='restoring'&&opt.phase!=='releasing'){
                        optStartRestore('OPT OFF: pending scan','ready');return;
                    }
                    if(opt.phase==='restoring'){optContinueRestore();return;}
                    if(opt.phase==='releasing'){optContinueRelease();return;}
                    if(opt.phase==='begin-scan'){optBeginScan();return;}
                    if(opt.phase==='preparing-scan'){optPrepareScan();return;}
                    if (opt.recovering === null) optBootRecovery();
                    if (opt.phase === 'recovering') {
                        const end = Date.now()+2;
                        for (let n=0; n<8 && opt.recoveryIndex<opt.recovering.length && Date.now()<=end; n++) optRecoverRecord(opt.recovering[opt.recoveryIndex++]);
                        if (opt.recoveryIndex >= opt.recovering.length) {
                            if (opt.journalText) call(M.text, opt.journalText, [str(JSON.stringify({ owner: 'fridman-smart-render-v1', pid: Process.id, records: [] }))], 'void');
                            log('OPT_RECOVERY_COMPLETE restoredFields=' + opt.restores);
                            if(opt.wanted)optBeginScan();
                            else{opt.phase='disabled';opt.ready=false;paintOptimization();log('OPT_IDLE '+JSON.stringify(optStats()));}
                        }
                        return;
                    }
                    if (opt.phase === 'waiting-for-world-camera') { if (now >= opt.nextScene) optBeginScan(); return; }
                    if (opt.phase === 'scanning') {
                        const end = Date.now()+2;
                        for (let n=0; n<4 && opt.scan<opt.scans.length && Date.now()<=end; n++) {
                            const q=opt.scans[opt.scan];
                            if (q.index>=q.count) { opt.scan++; continue; }
                            optRegister(optArrayElement(q.array,q.index++),q.kind);
                        }
                        if (opt.scan>=opt.scans.length) {
                            opt.scanRoots.splice(0).forEach(function (h) { freeHandle(h); });
                            opt.phase='ready'; opt.ready=true; opt.nextScene=now+1000;
                            opt.meshList=opt.entries.filter(function(e){return e.kind==='mesh';});
                            opt.skinList=opt.entries.filter(function(e){return e.kind==='skin'||e.kind==='lod';});
                            if (opt.interacted || opt.benchmark==='passed' || opt.benchmark==='skipped' || opt.benchmark==='disabled') optSetEnabled(opt.wanted,'scan-completed');
                            paintOptimization();
                            log('OPT_SCAN_COMPLETE ' + JSON.stringify(optStats()));
                        }
                        return;
                    }
                    if (now>=opt.nextScene) {
                        opt.nextScene=now+1000;
                        const cameraInvalid=!optExists(opt.camera)||!call(M.enabled,opt.camera,[],'bool')||call(M.cameraMask,opt.camera,[],'int')===0;
                        const newScene=optSceneHandle(),newCount=call(M.sceneCount,null,[],'int'),fingerprint=newScene+':'+newCount;
                        if(fingerprint!==opt.sceneFingerprint) {
                            if(opt.pendingSceneFingerprint!==fingerprint){opt.pendingSceneFingerprint=fingerprint;opt.pendingSceneSince=now;}
                            if(opt.benchmarkOwnedCap) {
                                releaseLimit('benchmark-scene-changed');opt.benchmarkOwnedCap=false;opt.wanted=opt.benchmarkOriginalWanted;
                            }
                            if(opt.benchmark!=='passed') {
                                opt.benchmark='skipped';
                                if(opt.ready&&!opt.enabled&&opt.wanted)optSetEnabled(true,'benchmark-skipped-scene-changed');
                            }
                        } else opt.pendingSceneFingerprint=null;
                        if(cameraInvalid) {
                            if(opt.benchmarkOwnedCap){releaseLimit('benchmark-camera-changed');opt.benchmarkOwnedCap=false;opt.wanted=opt.benchmarkOriginalWanted;}
                            if(opt.benchmark!=='passed')opt.benchmark='skipped';
                        }
                        const stableSceneChange=opt.pendingSceneFingerprint&&now-opt.pendingSceneSince>=2500&&now-opt.lastScanAt>=8000;
                        if(cameraInvalid||stableSceneChange) {
                            optStartRestore('camera-or-scene-changed','rescan');return;
                        }
                    }
                    if (!opt.enabled) { optBenchmarkTick(now); return; }
                    if (now>=opt.nextView) {
                        opt.nextView=now+200; opt.view=optReadView();
                        if (!opt.view) return;
                    }
                    optRefreshOne(now);
                    if (opt.enabled && now>=opt.nextPolicy) { opt.nextPolicy=now+250;optBuildPlans(); }
                    optApplyPlans();
                    optBenchmarkTick(now);
                    if (now>=opt.nextStats) { opt.nextStats=now+15000; log('OPT_STATS '+JSON.stringify(optStats())); }
                } catch (e) {
                    opt.error=String(e && e.stack || e);opt.enabled=false;opt.wanted=false;opt.phase='error';
                    log('OPT_ERROR '+opt.error);
                    try { optRestoreEntries('optimizer-error'); } catch(undoError) { log('OPT_UNDO_PENDING '+String(undoError)); }
                    paintOptimization();
                } finally {
                    opt.lastWorkMs=Date.now()-workStart;opt.peakWorkMs=Math.max(opt.peakWorkMs,opt.lastWorkMs);
                    if(!opt.peakWorkByPhase)opt.peakWorkByPhase={};
                    opt.peakWorkByPhase[workPhase]=Math.max(opt.peakWorkByPhase[workPhase]||0,opt.lastWorkMs);
                    if(opt.ready){if(!opt.workWindow)opt.workWindow=[];opt.workWindow.push(opt.lastWorkMs);if(opt.workWindow.length>120)opt.workWindow.shift();}
                }
            }
            function optimizationDispose() {
                opt.enabled=false;opt.wanted=false;opt.interacted=true;
                if (opt.recovering) while (opt.recoveryIndex<opt.recovering.length) optRecoverRecord(opt.recovering[opt.recoveryIndex++]);
                optRestoreEntries('explicit-dispose');
                opt.roots.splice(0).forEach(function(h){freeHandle(h);});
                opt.scanRoots.splice(0).forEach(function(h){freeHandle(h);});
                if(opt.releaseRoots)opt.releaseRoots.splice(0).forEach(function(h){freeHandle(h);});
                if (opt.journalGO) { call(M.active,opt.journalGO,[bool(false)],'void');call(M.destroy,null,[opt.journalGO],'void'); }
            }
            // LOCAL SANDBOX ONLY. This clone is never registered with HuntNet/GhostClient.
            // No server packets, authority changes, damage, rewards or account changes.
            const MP_ROOT='FridMan.Monster.Sandbox.20261120';
            const MP_SELF_TEST=false; // live movement/Roar/undo test passed on MONPLAY1; do not repeat automatically.
            const mp=state.monsterSandbox={phase:'boot',roots:[],catalogRoots:[],catalog:[],selected:0,
                buttons:{},holds:{},speed:3,animIndex:0,states:[],error:null,owned:null,holder:null,
                demo:MP_SELF_TEST?0:5,userTouched:!MP_SELF_TEST,autoForwardUntil:0,pointerEvents:0,selfTest:MP_SELF_TEST?'pending':'disabled',lastFrame:null};
            function mpVec(x,y,z){const p=Memory.alloc(12);p.writeFloat(x);p.add(4).writeFloat(y);p.add(8).writeFloat(z);return p;}
            function mpPin(o,catalog){if(o)(catalog?mp.catalogRoots:mp.roots).push(newHandle(o.handle,1));return o;}
            function mpString(o,max){return o?managedString(o.handle,max||512):'';}
            function mpName(o){return mpString(call(M.monName,o),256);}
            function mpStamp(o){return o?{id:call(M.objectID,o,[],'int'),native:optNativeIdentity(o)}:null;}
            function mpResolve(r){
                if(!r||!Number.isInteger(r.id)||!/^0x[0-9a-f]+$/i.test(r.native||''))return null;
                const o=call(M.objectFromID,null,[int(r.id)]);
                if(!o||!optExists(o)||optNativeIdentity(o)!==r.native)return null;
                return mpPin(o);
            }
            function mpEqual(a,b){return !!a&&!!b&&a.handle.equals(b.handle);}
            function mpSay(s){if(mp.message===s)return;mp.message=s;if(mp.statusText)call(M.text,mp.statusText,[str(s)],'void');log('MP_STATUS '+s);}
            let mpScaleField=null;
            function mpCameraScale(camera,value){
                if(!mpScaleField){mpScaleField=fieldFromName(C.MpZCam.handle,Memory.allocUtf8String('m_targetScaleFactor'));if(mpScaleField.isNull())throw new Error('Missing camera scale field metadata');}
                const data=Memory.alloc(4);
                if(value!==undefined){if(!Number.isFinite(value)||value<0||value>1000)throw new Error('Invalid camera scale recovery value');data.writeFloat(value);fieldSetValue(camera.handle,mpScaleField,data);}
                fieldGetValue(camera.handle,mpScaleField,data);const result=data.readFloat();
                if(!Number.isFinite(result)||result<0||result>1000)throw new Error('Unexpected camera scale value');return result;
            }
            function mpCurrentCamera(){
                const players=call(M.mpPlayers,null);
                if(!players)return null;
                const local=call(M.mpLocal,players);
                if(!local)return null;
                const cam=call(M.mpLocalCam,local);
                return cam&&optExists(cam)?cam:null;
            }
            function mpRestoreCamera(record,reason,journalText){
                if(!record||record.owner!=='fridman-local-monster-v1'||record.pid!==Process.id)return {restored:false,reason:'invalid-record'};
                const camera=mpResolve(record.camera),ours=mpResolve(record.target),before=mpResolve(record.originalTarget);
                if(!camera||!ours)return {restored:false,reason:'camera-or-clone-gone'};
                const current=call(M.mpFollow,camera),partial=record.undoStarted?mpResolve(record.undoTarget):null;
                if(!mpEqual(current,ours)&&!mpEqual(current,partial))return {restored:false,reason:'external-camera-owner-respected'};
                let target=partial||before,scale=mpResolve(record.originalScale)||before;
                if(!target){
                    const players=call(M.mpPlayers,null),local=players?call(M.mpLocal,players):null;
                    const player=local?call(M.mpLocalPlayer,local):null,character=player?call(M.mpCharacter,player):null;
                    target=character&&optExists(character)?call(M.componentTransform,character):null;scale=target;
                }
                if(!target)throw new Error('Cannot restore camera: original and current local character unavailable');
                // Journal a partial undo BEFORE the setter. A retry may finish scale restoration
                // only while the same original target still owns the camera; never follow a stale pointer.
                record.undoStarted=true;record.undoTarget=mpStamp(target);
                const journal=journalText||(record===mp.record?mp.journal:null);
                if(journal)call(M.text,journal,[str(JSON.stringify(record))],'void');
                if(!mpEqual(current,target))call(M.mpSetFollow,camera,[target,scale||target],'void');
                const ok=mpEqual(call(M.mpFollow,camera),target);
                if(!ok)throw new Error('Camera target undo readback failed');
                if(record.cameraScaleBefore!==undefined){const scale=mpCameraScale(camera,record.cameraScaleBefore);if(Math.abs(scale-record.cameraScaleBefore)>0.00001)throw new Error('Camera scale undo readback failed');}
                log('MP_CAMERA_RESTORED '+JSON.stringify({reason:reason,verified:true}));return {restored:true,verified:true};
            }
            function mpBootRecovery(){
                const old=call(M.find,null,[str(MP_ROOT)]);if(!old)return;
                const t=call(M.getComponent,old,[C.Text.type.object]);
                if(!t)throw new Error('Owned sandbox name already exists without recovery Text; refusing overwrite');
                const record=JSON.parse(mpString(call(M.textRead,t),12000));
                if(record.owner!=='fridman-local-monster-v1'||record.pid!==Process.id)throw new Error('Unknown sandbox recovery record; refusing overwrite');
                const oldTarget=call(M.transform,old);
                if(!record.target||call(M.objectID,oldTarget,[],'int')!==record.target.id||optNativeIdentity(oldTarget)!==record.target.native)throw new Error('Recovery root identity mismatch; refusing any camera write or deletion');
                const audit=mpRestoreCamera(record,'reinjection-recovery',t);mp.recoveredActive=true;
                call(M.active,old,[bool(false)],'void');call(M.destroy,null,[old],'void');
                mp.roots.splice(0).forEach(function(h){freeHandle(h);});
                log('MP_RECOVERY '+JSON.stringify(audit));
            }
            function mpJournal(){call(M.text,mp.journal,[str(JSON.stringify(mp.record))],'void');}
            function mpWorld(name){const go=mpPin(C.GameObject.alloc());call(M.ctor,go,[str(name)],'void');return go;}
            function mpChildOf(t,parent){return mpEqual(t,parent)||call(M.mpChildOf,t,[parent],'bool');}
            function mpOwnedComponent(c){return mpChildOf(call(M.componentTransform,c),mp.holderT);}
            function mpArray(go,c){return call(M.mpChildren,go,[c.type.object,bool(true)]);}
            function mpStrip(c){
                const a=mpArray(mp.clone,c);if(!a)return 0;
                const pin=newHandle(a.handle,1);let count=0;
                try{
                    const n=call(M.arrayLength,a,[],'int');if(n>256)throw new Error('Unexpectedly complex clone; not activated');
                    for(let i=0;i<n;i++){
                        const component=optArrayElement(a,i);
                        if(!component||!optExists(component))continue;
                        if(!mpOwnedComponent(component))throw new Error('Clone ownership check failed; nothing outside clone may be destroyed');
                        call(M.destroy,null,[component],'void');count++;
                    }
                }finally{freeHandle(pin);}
                return count;
            }
            function mpScan(enter,why){
                if(mp.owned){mpSay('EXIT the local copy before changing monster');return;}
                mp.catalogRoots.splice(0).forEach(function(h){freeHandle(h);});mp.catalog=[];mp.holds={};
                mp.scanArray=call(M.findByType,null,[C.MonComponent.type.object,int(0)]);
                if(mp.scanArray)mpPin(mp.scanArray,true);
                mp.scanCount=mp.scanArray?Math.min(1000,call(M.arrayLength,mp.scanArray,[],'int')):0;
                mp.scanIndex=0;mp.enterAfterScan=!!enter;mp.phase='scanning';
                mpSay('LOCAL COPY: finding current map monsters...');log('MP_SCAN_START '+JSON.stringify({components:mp.scanCount,reason:why}));
            }
            let mpScriptField=null;
            function mpScanOne(c){
                if(!c||!optExists(c))return;
                if(!mpScriptField)mpScriptField=fieldFromName(C.MonComponent.handle,Memory.allocUtf8String('script'));
                if(mpScriptField.isNull())throw new Error('Missing script field metadata');
                const p=Memory.alloc(Process.pointerSize).writePointer(NULL);fieldGetValue(c.handle,mpScriptField,p);
                if(p.readPointer().isNull())return;
                const instance=new Runtime.Object(p.readPointer());
                if(mpString(call(M.monScriptName,instance),256)!=='GhostVisual')return;
                const go=call(M.componentGO,c);if(!call(M.activeHierarchy,go,[],'bool'))return;
                const match=/^Ghost_([a-z0-9]+)_([0-9]+)$/i.exec(mpName(go));if(!match)return;
                if(mp.catalog.some(function(x){return x.id===call(M.objectID,go,[],'int');}))return;
                mp.catalog.push({go:mpPin(go,true),id:call(M.objectID,go,[],'int'),type:match[1]});
            }
            function mpSourceAudit(go){
                // Fail closed for unknown native components, and for Animator state scripts.
                const allowed=['Transform','Animator','SkinnedMeshRenderer','MeshRenderer','MeshFilter','ZepetoScriptBehaviourComponent','AudioSource','BoxCollider','CapsuleCollider','SphereCollider','MeshCollider','Rigidbody','CharacterController','LODGroup'];
                const a=mpArray(go,C.Component),pin=a?newHandle(a.handle,1):null,types={};
                try{
                    const n=a?call(M.arrayLength,a,[],'int'):0;if(n<1||n>256)throw new Error('Unexpected source hierarchy size; not cloned');
                    for(let i=0;i<n;i++){
                        const c=optArrayElement(a,i);if(!c||!optExists(c))continue;const name=c.class.name;types[name]=(types[name]||0)+1;
                        if(allowed.indexOf(name)<0)throw new Error('Source component not yet audited: '+name);
                        if(name==='Animator'){
                            const behaviours=call(M.mpAnimBehaviours,c,[C.MpStateBehaviour.type.object]);
                            if(behaviours){const h=newHandle(behaviours.handle,1);try{if(call(M.arrayLength,behaviours,[],'int')!==0)throw new Error('Source Animator has state-machine scripts; refusing a gameplay-capable copy');}finally{freeHandle(h);}}
                        }
                    }
                }finally{if(pin!==null)freeHandle(pin);}
                log('MP_SOURCE_AUDIT '+JSON.stringify({components:types,stateMachineScripts:0,originalObjectsModified:false}));
            }
            function mpVisualAudit(){
                const a=mpArray(mp.clone,C.WorldRenderer),pin=a?newHandle(a.handle,1):null;let count=0,enabled=0,visible=0;
                try{const n=a?Math.min(256,call(M.arrayLength,a,[],'int')):0;for(let i=0;i<n;i++){const c=optArrayElement(a,i);if(!c||!optExists(c))continue;count++;if(call(M.rendererEnabled,c,[],'bool'))enabled++;if(call(M.rendererVisible,c,[],'bool'))visible++;}}
                finally{if(pin!==null)freeHandle(pin);}
                return {renderers:count,enabled:enabled,visible:visible,clonePosition:call(M.worldPosition,mp.rootT,[],'vec3'),cameraPosition:call(M.worldPosition,mp.cameraT,[],'vec3')};
            }
            function mpPrepare(){
                const selected=mp.catalog[mp.selected%mp.catalog.length];
                if(!selected||!optExists(selected.go))throw new Error('Selected live monster disappeared; refresh list');
                mpSourceAudit(selected.go);
                const camera=mpPin(mpCurrentCamera());
                if(!camera||!call(M.enabled,camera,[],'bool')||!call(M.mpIsFollow,camera,[],'bool'))throw new Error('The map SDK camera is paused; sandbox did not take it over');
                const original=mpPin(call(M.mpFollow,camera));if(!original||!optExists(original))throw new Error('No live original camera target');
                const players=call(M.mpPlayers,null),local=call(M.mpLocal,players),player=call(M.mpLocalPlayer,local);
                const character=player?call(M.mpCharacter,player):null;
                const scale=mpPin(character&&optExists(character)?call(M.componentTransform,character):original);
                const cam=mpPin(call(M.mpUnityCamera,camera));if(!cam||!optExists(cam))throw new Error('No Unity camera behind SDK camera');
                mp.camera=camera;mp.cameraT=mpPin(call(M.componentTransform,cam));mp.type=selected.type;
                // Root has an active, disabled Text for recovery; its VISUAL HOLDER starts inactive.
                mp.owned=mpWorld(MP_ROOT);mp.journal=mpPin(call(M.add,mp.owned,[C.Text.type.object]));
                call(M.behaviourEnabled,mp.journal,[bool(false)],'void');call(M.raycast,mp.journal,[bool(false)],'void');
                mp.rootT=mpPin(call(M.transform,mp.owned));call(M.mpSetLayer,mp.owned,[int(2)],'void');call(M.persistent,null,[mp.owned],'void');
                mp.record={owner:'fridman-local-monster-v1',pid:Process.id,camera:mpStamp(camera),originalTarget:mpStamp(original),originalScale:mpStamp(scale),cameraScaleBefore:mpCameraScale(camera),target:mpStamp(mp.rootT)};
                mpJournal();
                mp.holder=mpWorld('FridMan.LocalMonster.Visual');call(M.active,mp.holder,[bool(false)],'void');
                mp.holderT=mpPin(call(M.transform,mp.holder));call(M.parent,mp.holderT,[mp.rootT,bool(false)],'void');
                const sourceT=call(M.transform,selected.go),pos=call(M.worldPosition,sourceT,[],'vec3');
                // Offset the copy slightly; the authoritative NPC is never moved or disabled.
                call(M.mpSetPosition,mp.rootT,[mpVec(pos.x+1.5,pos.y+0.12,pos.z)],'void');
                mp.clone=mpPin(call(M.mpInstantiate,null,[selected.go,mp.holderT,bool(false)]));
                if(!mp.clone||call(M.activeHierarchy,mp.clone,[],'bool')||mp.clone.class.name!=='GameObject'||call(M.objectID,mp.clone,[],'int')===selected.id)throw new Error('Distinct GameObject clone verification failed');
                mp.cloneT=mpPin(call(M.transform,mp.clone));
                if(!mpChildOf(mp.cloneT,mp.holderT))throw new Error('New visual is not owned by sandbox holder');
                call(M.mpSetName,mp.clone,[str('FridMan.LocalCopy.'+mp.type)],'void');
                call(M.mpLocalPosition,mp.cloneT,[mpVec(0,0,0)],'void');call(M.mpLocalEuler,mp.cloneT,[mpVec(0,0,0)],'void');
                // Destroy ONLY components on this owned, still-inactive clone. Never call Initialize/Start/Spawn on original scripts.
                const stripped={scripts:mpStrip(C.MpMono),colliders:mpStrip(C.MpCollider),rigidbodies:mpStrip(C.Rigidbody),audio:mpStrip(C.MpAudio)};
                const anims=mpArray(mp.clone,C.Animator);
                if(anims){const pin=newHandle(anims.handle,1);try{
                    const n=call(M.arrayLength,anims,[],'int');
                    for(let i=0;i<n;i++){const a=optArrayElement(anims,i);if(!a||!optExists(a))continue;if(!mpOwnedComponent(a))throw new Error('Animator outside owned copy');
                        if(!mp.animator)mp.animator=mpPin(a);
                        call(M.mpFireEvents,a,[bool(false)],'void');call(M.mpRootMotion,a,[bool(false)],'void');call(M.mpAnimSpeed,a,[float(1)],'void');call(M.mpAnimCulling,a,[int(0)],'void');call(M.behaviourEnabled,a,[bool(true)],'void');}
                }finally{freeHandle(pin);}}
                mp.cc=mpPin(call(M.add,mp.owned,[C.MpCC.type.object]));
                call(M.mpColliderEnabled,mp.cc,[bool(false)],'void');
                call(M.mpHeight,mp.cc,[float(1.8)],'void');call(M.mpRadius,mp.cc,[float(0.38)],'void');
                call(M.mpCenter,mp.cc,[mpVec(0,0.9,0)],'void');call(M.mpStep,mp.cc,[float(0.3)],'void');call(M.mpSlope,mp.cc,[float(45)],'void');
                mp.waitFrame=call(M.frame,null,[],'int')+2;mp.phase='stripping';mp.vertical=0;mp.lastFrame=null;mp.lastTime=Date.now();
                log('MP_CLONE_PREPARED '+JSON.stringify({type:mp.type,distinctObject:true,parentInactive:true,stripped:stripped,originalNpcWrites:0,serverActions:0}));
            }
            function mpCommit(){
                for(const c of [C.MpMono,C.MpCollider,C.Rigidbody,C.MpAudio]){
                    const a=mpArray(mp.clone,c);if(a){const pin=newHandle(a.handle,1);let n;try{n=call(M.arrayLength,a,[],'int');}finally{freeHandle(pin);}if(n)throw new Error('Deferred clone stripping not complete');}
                }
                call(M.active,mp.holder,[bool(true)],'void');call(M.mpColliderEnabled,mp.cc,[bool(true)],'void');
                // The new capsule ignores all live character controllers, so the copy cannot block players.
                const all=call(M.findByType,null,[C.MpCC.type.object,int(0)]);
                if(all){const pin=newHandle(all.handle,1);try{const n=call(M.arrayLength,all,[],'int');if(n>128)throw new Error('Too many live controllers; sandbox disabled');for(let i=0;i<n;i++){const c=optArrayElement(all,i);if(c&&optExists(c)&&!mpEqual(c,mp.cc))call(M.mpIgnoreCollision,null,[mp.cc,c,bool(true)],'void');}}finally{freeHandle(pin);}}
                call(M.mpSetFollow,mp.camera,[mp.rootT,mpResolve(mp.record.originalScale)||mp.rootT],'void');
                if(!mpEqual(call(M.mpFollow,mp.camera),mp.rootT))throw new Error('Local camera target readback did not change');
                mp.animReadyFrame=call(M.frame,null,[],'int')+1;mp.animWaitEnd=Date.now()+1500;mp.phase='warming';
            }
            function mpStateInfo(){
                if(!mp.animator||!optExists(mp.animator))return null;
                const box=call(M.mpAnimInfo,mp.animator,[int(0)]),pin=newHandle(box.handle,1);
                try{return {short:call(M.mpAnimShort,unbox(box.handle),[],'int'),full:call(M.mpAnimFull,unbox(box.handle),[],'int'),time:call(M.mpAnimTime,unbox(box.handle),[],'float')};}
                finally{freeHandle(pin);}
            }
            function mpDiscoverStates(){
                mp.states=[];mp.animIndex=0;mp.lastAnim='';
                if(!mp.animator||!call(M.mpAnimReady,mp.animator,[],'bool'))return;
                const names=['Idle','Walk','Run','Attack','Roar','Howl','Search','Chase','Sprint','Stand'];
                const controller=call(M.mpAnimController,mp.animator);
                const clips=controller?call(M.mpClips,controller):null;
                if(clips){const pin=newHandle(clips.handle,1);try{const n=Math.min(80,call(M.arrayLength,clips,[],'int'));for(let i=0;i<n;i++){const clip=optArrayElement(clips,i);if(clip)names.push(mpName(clip));}}finally{freeHandle(pin);}}
                const seen={};
                for(const name of names){if(seen[name])continue;seen[name]=true;
                    for(const stateName of [name,'Base Layer.'+name]){
                        const hash=call(M.mpHash,null,[str(stateName)],'int');
                        if(call(M.mpHasState,mp.animator,[int(0),int(hash)],'bool')){mp.states.push({name:name,state:stateName,hash:hash});break;}
                    }
                }
                log('MP_ANIMATIONS '+JSON.stringify({type:mp.type,states:mp.states.map(function(x){return x.name;}),animationOnly:true}));
            }
            function mpPlay(s,why){
                if(!s||!mp.animator||!optExists(mp.animator)||mp.lastAnim===s.state)return;
                call(M.mpPlay,mp.animator,[str(s.state),int(0),float(0)],'void');mp.lastAnim=s.state;
                if(why){mp.animProof={name:s.name,hash:s.hash,at:Date.now()+100,deadline:Date.now()+1000};log('MP_ANIMATION_REQUEST '+JSON.stringify({name:s.name,hash:s.hash,reason:why,serverDamage:false}));}
            }
            function mpAnimation(why){
                if(mp.phase!=='playing'||!mp.states.length){mpSay('No available animation state on this local copy');return;}
                const specials=mp.states.filter(function(s){return !/idle|walk|run|sprint/i.test(s.name);});
                const list=specials.length?specials:mp.states;
                const s=list[mp.animIndex++%list.length];mp.lastAnim='';mpPlay(s,why);mp.animUntil=Date.now()+1600;
                mpSay('LOCAL '+mp.type+' | ANIM '+s.name+' | no server damage');
            }
            function mpExit(reason){
                if(mp.inputTrace)mpFinishInputAudit('exit');mp.animProof=null;
                mp.holds={};mp.autoForwardUntil=0;
                let audit={restored:false,reason:'no-owned-copy'};
                if(mp.owned&&optExists(mp.owned)){
                    // Restore BEFORE destroying our target. If undo fails, keep root + journal for a retry, not a dangling camera.
                    audit=mpRestoreCamera(mp.record,reason);
                    call(M.active,mp.owned,[bool(false)],'void');call(M.destroy,null,[mp.owned],'void');
                }
                mp.roots.splice(0).forEach(function(h){freeHandle(h);});
                mp.owned=null;mp.holder=null;mp.rootT=null;mp.clone=null;mp.animator=null;mp.cc=null;mp.camera=null;mp.record=null;
                mp.phase='cooldown';mp.cooldownUntil=Date.now()+200;mp.lastFrame=null;
                if(mp.controls)call(M.active,mp.controls,[bool(false)],'void');
                mp.lastUndo=audit;mpSay('LOCAL COPY OFF | '+(audit.verified?'camera returned':'camera not overwritten')+' | ENTER to test again');
                log('MP_EXIT '+JSON.stringify({reason:reason,cameraAudit:audit,ownedCloneRemoved:true,originalNpcWrites:0,serverActions:0}));
                return audit;
            }
            function mpCancelDemo(){mp.userTouched=true;mp.autoForwardUntil=0;if(mp.demo<5){mp.demo=-1;mp.selfTest='cancelled-by-user';}}
            function mpAction(action,source){
                if(source==='game-input')mpCancelDemo();
                try{
                    if(action==='exit'||(action==='enter'&&mp.owned)){mp.enterAfterScan=false;mpExit('button-exit');return;}
                    if(action==='enter'){botAction('stop','local-monster-selected');if(mp.phase==='idle'||mp.phase==='error')mpScan(true,'button-enter');return;}
                    if(action==='next'){
                        if(mp.owned){mpSay('EXIT first, then choose another currently loaded monster');return;}
                        if(!mp.catalog.length){mpScan(false,'button-refresh');return;}
                        mp.selected=(mp.selected+1)%mp.catalog.length;mpSay('LOCAL '+mp.catalog[mp.selected].type+' | '+mp.catalog.length+' loaded | ENTER');return;
                    }
                    if(action==='anim'){mpAnimation('button-handler');return;}
                    if(action==='speed'){mp.speed=mp.speed===3?5:3;mpSay('LOCAL '+(mp.type||'COPY')+' | speed '+mp.speed+' | no server effects');}
                }catch(e){mpFault(e);}
            }
            function mpHeld(key){return !!mp.holds[key]&&Object.keys(mp.holds[key]).length>0;}
            function mpInput(x,z){const n=Math.hypot(x,z);return n>1?{x:x/n,z:z/n}:{x:x,z:z};}
            function mpFinishInputAudit(reason){
                if(!mp.inputTrace)return;const t=mp.inputTrace;mp.inputTrace=null;
                const p=mp.rootT&&optExists(mp.rootT)?call(M.worldPosition,mp.rootT,[],'vec3'):t.last;
                log('MP_INPUT_MOVEMENT '+JSON.stringify({source:'game-input',reason:reason,frames:t.frames,
                    pathMetres:t.path,displacementMetres:Math.hypot(p.x-t.from.x,p.z-t.from.z),milliseconds:Date.now()-t.at}));
            }
            function mpMove(now){
                const frame=call(M.frame,null,[],'int');if(frame===mp.lastFrame)return;mp.lastFrame=frame;
                const dt=Math.max(0,Math.min(0.05,(now-mp.lastTime)/1000));mp.lastTime=now;
                if(!call(M.focused,null,[],'bool')){mp.holds={};return;}
                if(!optExists(mp.owned)||!optExists(mp.camera))throw new Error('Local copy or camera disappeared');
                if(optSceneHandle()!==mp.scene){mpExit('scene-changed');return;}
                if(!mpEqual(call(M.mpFollow,mp.camera),mp.rootT)){mpExit('map-camera-took-control');return;}
                const raw=mpInput((mpHeld('right')?1:0)-(mpHeld('left')?1:0),(mpHeld('up')||now<mp.autoForwardUntil?1:0)-(mpHeld('down')?1:0));
                const f=call(M.worldForward,mp.cameraT,[],'vec3'),len=Math.hypot(f.x,f.z)||1;
                const fx=f.x/len,fz=f.z/len,dx=(fx*raw.z+fz*raw.x)*mp.speed,dz=(fz*raw.z-fx*raw.x)*mp.speed;
                const realMotion=mpHeld('up')||mpHeld('down')||mpHeld('left')||mpHeld('right');
                if(realMotion&&!mp.inputTrace){const p=call(M.worldPosition,mp.rootT,[],'vec3');mp.inputTrace={from:p,last:p,path:0,frames:0,at:now};}
                if(!realMotion&&mp.inputTrace)mpFinishInputAudit('pointer-release');
                const grounded=call(M.mpGrounded,mp.cc,[],'bool');mp.vertical=grounded&&mp.vertical<0?-1:Math.max(-18,mp.vertical-9.81*dt);
                call(M.mpMove,mp.cc,[mpVec(dx*dt,mp.vertical*dt,dz*dt)],'void');
                if(mp.inputTrace){const t=mp.inputTrace,p=call(M.worldPosition,mp.rootT,[],'vec3');t.path+=Math.hypot(p.x-t.last.x,p.z-t.last.z);t.last=p;t.frames++;}
                if(mp.visualCheckAt&&now>=mp.visualCheckAt){mp.visualCheckAt=0;log('MP_VISUAL '+JSON.stringify(mpVisualAudit()));}
                if(mp.animProof&&now>=mp.animProof.at){const proof=mp.animProof,info=mpStateInfo(),matched=!!info&&(info.short===proof.hash||info.full===proof.hash)&&info.time>0;
                    if(matched||now>=proof.deadline){mp.animProof=null;log('MP_ANIMATION_READBACK '+JSON.stringify({name:proof.name,hashMatched:matched,normalizedTime:info?info.time:null,animationOnly:true}));}}

                if(Math.abs(dx)+Math.abs(dz)>0.01)call(M.mpSetEuler,mp.rootT,[mpVec(0,Math.atan2(dx,dz)*180/Math.PI,0)],'void');
                if(now>(mp.animUntil||0)){
                    const moving=Math.abs(raw.x)+Math.abs(raw.z)>0.01;
                    const preferred=moving?(mp.speed>3?['Run','Sprint','Walk']:['Walk','Run']):['Idle','Stand'];
                    let chosen=null;for(const name of preferred){chosen=mp.states.find(function(s){return s.name.toLowerCase()===name.toLowerCase();});if(chosen)break;}
                    mpPlay(chosen,null);
                }
                if(!mp.userTouched)mpDemo(now);
            }
            function mpDemo(now){
                if(mp.demo===0){mp.demoFrom=call(M.worldPosition,mp.rootT,[],'vec3');mp.autoForwardUntil=now+350;mp.demoUntil=now+500;mp.demo=1;}
                else if(mp.demo===1&&now>=mp.demoUntil){
                    const p=call(M.worldPosition,mp.rootT,[],'vec3');mp.testMove=Math.hypot(p.x-mp.demoFrom.x,p.z-mp.demoFrom.z);
                    const s=mp.states.find(function(x){return /attack|roar|howl/i.test(x.name);})||mp.states[0];
                    if(s){mp.lastAnim='';mpPlay(s,'shared-handler-self-test');mp.demoAnim=s;mp.animUntil=now+1500;}
                    mp.demo=2;mp.demoUntil=now+500;
                }else if(mp.demo===2&&now>=mp.demoUntil){
                    const info=mpStateInfo(),s=mp.demoAnim;mp.testAnim=s&&info?{name:s.name,hashMatched:info.short===s.hash||info.full===s.hash,normalizedTime:info.time}:null;
                    mp.testCamera=mpEqual(call(M.mpFollow,mp.camera),mp.rootT);mp.testVisual=mpVisualAudit();mp.testUndo=mpExit('self-test-return');mp.demo=3;
                }else if(mp.demo===4){
                    mp.selfTest=mp.testMove>0.02&&mp.testCamera&&mp.testVisual&&mp.testVisual.visible>0&&mp.testUndo&&mp.testUndo.verified&&(!mp.demoAnim||(mp.testAnim&&mp.testAnim.hashMatched&&mp.testAnim.normalizedTime>0))?'passed':'partial';mp.demo=5;
                    log('MP_SELFTEST '+JSON.stringify({result:mp.selfTest,cloneMovedMetres:mp.testMove,cameraFollowVerified:mp.testCamera,
                        animation:mp.testAnim,visual:mp.testVisual,undo:mp.testUndo,finalMode:'playing-local-copy',physicalTapSynthesized:false,originalNpcWrites:0,serverActions:0}));
                }
            }
            function mpFault(e){
                mp.error=String(e&&e.stack||e);log('MP_ERROR '+mp.error);
                try{mpExit('sandbox-error');}catch(undo){log('MP_UNDO_PENDING '+String(undo));}
                mp.phase='error';mpSay('LOCAL COPY ERROR | '+String(e).slice(0,105));
            }
            function monsterSandboxTick(now){
                try{
                    if(mp.verifyAt&&call(M.frame,null,[],'int')>=mp.verifyAt){
                        mp.verifyAt=0;const checks=[];
                        for(const b of Object.values(mp.buttons))if(!b.hold&&b.action!=='speed'){const r=renderCheck(b.text,b.go,b.rect);checks.push({action:b.action,ok:renderOK(r)});}
                        log('MP_BUTTON_RENDER_CHECK '+JSON.stringify(checks));
                    }
                    if(mp.phase==='boot'){mpBootRecovery();mp.phase='idle';mpScan(MP_SELF_TEST||!!mp.recoveredActive,MP_SELF_TEST?'startup-local-self-test':'startup-local-panel');return;}
                    if(mp.phase==='scanning'){
                        const end=Date.now()+2;
                        for(let n=0;n<4&&mp.scanIndex<mp.scanCount&&Date.now()<=end;n++)mpScanOne(optArrayElement(mp.scanArray,mp.scanIndex++));
                        if(mp.scanIndex>=mp.scanCount){
                            mp.selected=mp.catalog.length?mp.selected%mp.catalog.length:0;mp.phase='idle';
                            log('MP_CATALOG '+JSON.stringify({types:mp.catalog.map(function(x){return x.type;}),liveMonsters:mp.catalog.length}));
                            if(!mp.catalog.length){mp.selfTest='skipped-no-live-monster';mpSay('No live monster on this scene | ENTER to refresh');return;}
                            mpSay('LOCAL '+mp.catalog[mp.selected].type+' | '+mp.catalog.length+' loaded | ENTER');
                            if(mp.enterAfterScan){mp.scene=optSceneHandle();mpPrepare();}
                        }return;
                    }
                    if(mp.phase==='stripping'){if(call(M.frame,null,[],'int')>=mp.waitFrame)mpCommit();return;}
                    if(mp.phase==='warming'){
                        if(call(M.frame,null,[],'int')<mp.animReadyFrame)return;
                        if(mp.animator&&!call(M.mpAnimReady,mp.animator,[],'bool')&&now<mp.animWaitEnd)return;
                        mpDiscoverStates();mp.phase='playing';mp.lastTime=now;mp.lastFrame=null;mp.visualCheckAt=now+250;
                        call(M.active,mp.controls,[bool(true)],'void');mpSay('LOCAL '+mp.type+' | use arrows + ANIM | no server damage');
                        const controls=[];for(const b of Object.values(mp.buttons))if(b.hold||b.action==='speed'){const r=renderCheck(b.text,b.go,b.rect);controls.push({action:b.action,ok:renderOK(r)});}log('MP_CONTROLS_RENDER_CHECK '+JSON.stringify(controls));
                        log('MP_ENTER_CONFIRMED '+JSON.stringify({type:mp.type,cameraFollowVerified:mpEqual(call(M.mpFollow,mp.camera),mp.rootT),cloneActive:call(M.activeHierarchy,mp.clone,[],'bool'),animations:mp.states.map(function(s){return s.name;}),serverActions:0}));return;
                    }
                    if(mp.phase==='cooldown'&&now>=mp.cooldownUntil){mp.phase='idle';if(mp.demo===3&&!mp.userTouched){mp.demo=4;mpScan(true,'self-test-resume');}return;}
                    if(mp.phase==='playing')mpMove(now);
                }catch(e){mpFault(e);}
            }
            function mpButton(parent,name,caption,action,x,y,w,h,bottom){
                const item=create(name,parent);layout(item.rect,x,y,w,h);
                if(bottom){call(M.anchorMin,item.rect,[vec(0,0)],'void');call(M.anchorMax,item.rect,[vec(0,0)],'void');call(M.pivot,item.rect,[vec(0,0)],'void');call(M.position,item.rect,[vec(x,y)],'void');}
                const image=add(item.go,C.Image);call(M.color,image,[color(0.16,0.22,0.29,0.96)],'void');call(M.raycast,image,[bool(true)],'void');
                const button=add(item.go,C.Button),text=label(item.go,name+' label',caption,action.indexOf('hold:')===0?30:23);
                const tr=call(M.componentTransform,text);call(M.size,tr,[vec(w,h)],'void');
                const b={button:button,text:text,go:item.go,rect:item.rect,action:action,hold:action.indexOf('hold:')===0?action.slice(5):null};mp.buttons[button.handle.toString()]=b;return b;
            }
            function monsterSandboxBuild(){
                mpButton(root,'Local monster toggle','LOCAL MON','enter',28,-300,190,64,false);
                mpButton(root,'Local monster next','NEXT','next',230,-300,190,64,false);
                mpButton(root,'Local monster animation','ANIM','anim',432,-300,190,64,false);
                mpButton(root,'Local monster exit','EXIT','exit',634,-300,190,64,false);
                mp.statusText=label(root,'Local monster status','LOCAL COPY: preparing',22);layout(call(M.componentTransform,mp.statusText),28,-370,900,76);
                const controls=create('Local monster movement',root);mp.controls=controls.go;
                call(M.anchorMin,controls.rect,[vec(0,0)],'void');call(M.anchorMax,controls.rect,[vec(1,1)],'void');call(M.pivot,controls.rect,[vec(0.5,0.5)],'void');call(M.position,controls.rect,[vec(0,0)],'void');call(M.size,controls.rect,[vec(0,0)],'void');
                mpButton(controls.go,'Local UP','UP','hold:up',138,202,92,92,true);
                mpButton(controls.go,'Local LEFT','LEFT','hold:left',38,102,92,92,true);
                mpButton(controls.go,'Local RIGHT','RIGHT','hold:right',238,102,92,92,true);
                mpButton(controls.go,'Local DOWN','DOWN','hold:down',138,2,92,92,true);
                mpButton(controls.go,'Local speed','SPEED','speed',346,2,160,76,true);
                call(M.active,mp.controls,[bool(false)],'void');mp.verifyAt=call(M.frame,null,[],'int')+3;
            }

            // Open ONLY through the map's existing, server-gated OnRankHold handler.
            // Never set _allowed/_evOn/_shown, fake an event, activate native UI by force,
            // or press any developer action. Only the existing CheatToggle may be pressed.
            const DEV_MENU_ATTEMPT=false; // completed task; do not repeat a denied menu-opening attempt.
            const dm=state.developerMenu={phase:DEV_MENU_ATTEMPT?'waiting':'done',roots:[],scanIndex:0,candidates:[],started:0,
                gateHandlerInvoked:false,nativeTogglePressed:false,result:null};
            function dmPin(o){if(o)dm.roots.push(newHandle(o.handle,1));return o;}
            function dmRelease(){dm.roots.splice(0).forEach(function(h){freeHandle(h);});}
            function dmFinish(status,extra){
                dm.phase='done';dm.result=Object.assign({status:status,gateHandlerInvoked:dm.gateHandlerInvoked,
                    nativeTogglePressed:dm.nativeTogglePressed,accessFlagsModified:false,developerActionsInvoked:0},extra||{});
                log('DEV_MENU_RESULT '+JSON.stringify(dm.result));try{dmProbeCleanup();}catch(e){log('DEV_MENU_PROBE_CLEANUP_PENDING '+String(e));}dmRelease();
            }
            // Bounded game-context diagnostic: read ONLY this CheatMenu's Boolean gate
            // and enumerated reason. If already permitted, call its SAME normal handler.
            // Result transport is our own disabled Text, never an original UI field.
            function dmObjectField(o,c,name){
                const field=fieldFromName(c.handle,Memory.allocUtf8String(name));if(field.isNull())throw new Error('Missing menu diagnostic field: '+name);
                const p=Memory.alloc(Process.pointerSize).writePointer(NULL);fieldGetValue(o.handle,field,p);
                return p.readPointer().isNull()?null:new Runtime.Object(p.readPointer());
            }
            function dmProbeCleanup(){
                if(dm.probeGO&&optExists(dm.probeGO)&&dm.probeStamp&&call(M.objectID,dm.probeGO,[],'int')===dm.probeStamp.id&&optNativeIdentity(dm.probeGO)===dm.probeStamp.native){call(M.destroy,null,[dm.probeGO],'void');}
                dm.probeGO=null;dm.probeText=null;
            }
            function dmProbeGate(now){
                dm.probeAttempted=true;
                const context=dmObjectField(dm.component,C.MonComponent,'_context');
                if(!context||!call(M.dmContextAlive,context,[],'bool'))throw new Error('Menu script context unavailable; no alternate execution attempted');
                const environment=call(M.dmEnvironment,context);if(!environment)throw new Error('No menu script environment');
                const script=dmObjectField(dm.component,C.MonComponent,'script'),asset=script?call(M.monScriptAsset,script):null;
                const path=asset?mpString(dmObjectField(asset,C.MonAsset,'assetPath'),512):'';
                if(!/^Assets\/Project\/Scripts\/(?:Dev|Debug)\/CheatMenu\.ts$/.test(path))throw new Error('Unexpected native menu module path; not evaluated');
                const name='FridMan.DevMenu.Result.'+Process.id;
                if(call(M.find,null,[str(name)]))throw new Error('Diagnostic result name already in use; refusing overwrite');
                dm.probeGO=dmPin(C.GameObject.alloc());call(M.ctor,dm.probeGO,[str(name)],'void');dm.probeStamp=mpStamp(dm.probeGO);
                dm.probeText=dmPin(call(M.add,dm.probeGO,[C.Text.type.object]));
                call(M.behaviourEnabled,dm.probeText,[bool(false)],'void');call(M.raycast,dm.probeText,[bool(false)],'void');
                const code='(function(){var t=null,r={found:false};try{var U=require("UnityEngine"),UI=require("UnityEngine.UI");'+
                    'var g=U.GameObject.Find('+JSON.stringify(name)+');t=g?g.GetComponent($typeof(UI.Text)):null;'+
                    'var Mod=require('+JSON.stringify(path)+'),cm=U.Object.FindObjectOfType($typeof(Mod.default));'+
                    'if(cm){var allowed=cm._allowed,evOn=cm._evOn,why=cm._evWhy,shown=cm._shown;'+
                    'r={found:true,allowed:typeof allowed==="boolean"?allowed:null,evOn:typeof evOn==="boolean"?evOn:null,why:["local","list","no",""] .indexOf(why)>=0?why:"other",shown:typeof shown==="boolean"?shown:null};'+
                    'if(allowed===true&&shown!==true){r.normalHandlerReturned=cm.OnRankHold()===true;r.allowed=typeof cm._allowed==="boolean"?cm._allowed:null;r.shown=typeof cm._shown==="boolean"?cm._shown:null;}}'+
                    '}catch(e){r={error:String(e).slice(0,160)};}if(t)t.text=JSON.stringify(r);})();';
                call(M.dmEval,environment,[str(code),str('FridMan.NativeMenuGate')],'void');
                dm.phase='probe-readback';dm.probeAt=now+100;dm.probeFrame=call(M.frame,null,[],'int')+1;
                log('DEV_MENU_GATE_PROBE_RETURNED '+JSON.stringify({resultNotYetRead:true,accessFlagsModified:false}));
            }
            function dmProbeReadback(now){
                if(now<dm.probeAt||call(M.frame,null,[],'int')<dm.probeFrame)return;
                const text=mpString(call(M.textRead,dm.probeText),2048),result=JSON.parse(text);dm.gateProbe=result;
                log('DEV_MENU_GATE_READBACK '+JSON.stringify(result));dmProbeCleanup();
                if(result.allowed===false){dmFinish(result.evOn===false&&result.why===''?'server-allowance-not-received':'server-gate-not-allowed',{gate:result});return;}
                if(result.allowed!==true){dmFinish('gate-diagnostic-unavailable-no-bypass',{gate:result});return;}
                dmNativeOpen(now);
            }
            function dmStillLive(){return optExists(dm.component)&&optExists(dm.toggleGO)&&optExists(dm.panelGO)&&call(M.enabled,dm.component,[],'bool');}
            function dmNativeOpen(now){
                if(!dmStillLive()){dmFinish('scene-or-component-changed');return;}
                const visible=call(M.activeHierarchy,dm.toggleGO,[],'bool')&&call(M.enabled,dm.toggleButton,[],'bool');
                if(!visible){dmFinish('not-opened-by-native-gated-handler',{nativeToggleVisible:false,
                    notice:'No access flag was changed. A hidden toggle alone cannot distinguish a denied server gate from an unsupported script invocation.'});return;}
                if(!call(M.activeHierarchy,dm.panelGO,[],'bool')){
                    // Audited callback: panel visibility + OnTop/FitPanel only. No item callback is invoked.
                    call(M.press,dm.toggleButton,[],'void');dm.nativeTogglePressed=true;
                }
                dm.phase='verifying';dm.verifyAt=now+300;dm.verifyFrame=call(M.frame,null,[],'int')+2;
            }
            function dmRenderAudit(){
                call(M.force,null,[],'void');
                const box=call(M.rect,dm.panelT),data=unbox(box.handle),width=data.add(8).readFloat(),height=data.add(12).readFloat();
                const canvas=call(M.parentComponent,dm.panelT,[C.Canvas.type.object]);
                const array=call(M.mpChildren,dm.panelGO,[C.Text.type.object,bool(true)]),pin=array?newHandle(array.handle,1):null;
                let texts=0,rendered=0;const examples=[];
                try{
                    const n=array?Math.min(128,call(M.arrayLength,array,[],'int')):0;
                    for(let i=0;i<n;i++){
                        const t=optArrayElement(array,i);if(!t||!optExists(t))continue;texts++;
                        if(!call(M.activeHierarchy,call(M.componentGO,t),[],'bool'))continue;
                        const generator=call(M.generator,t),renderer=call(M.renderer,t);
                        const vertices=generator?call(M.vertexCount,generator,[],'int'):0,culled=!renderer||call(M.cull,renderer,[],'bool');
                        if(vertices>4&&!culled){rendered++;if(examples.length<6){let text='';try{text=mpString(call(M.textRead,t),128).slice(0,64);}catch(_){}examples.push({caption:text,vertices:vertices,culled:false});}}
                    }
                }finally{if(pin!==null)freeHandle(pin);}
                return {panelActive:call(M.activeHierarchy,dm.panelGO,[],'bool'),toggleActive:call(M.activeHierarchy,dm.toggleGO,[],'bool'),
                    canvasActive:!!canvas&&call(M.enabled,canvas,[],'bool'),width:width,height:height,textComponents:texts,
                    renderedTexts:rendered,examples:examples,screenshot:false};
            }
            function developerMenuTick(now){
                if(dm.phase==='done')return;
                try{
                    if(!dm.started){dm.started=now;dm.waitUntil=now+700;dm.deadline=now+15000;}
                    if(now>dm.deadline){dmFinish('timed-out-without-forcing-access');return;}
                    if(dm.phase==='waiting'){
                        if(now<dm.waitUntil||['boot','scanning','stripping','warming'].indexOf(mp.phase)>=0)return;
                        dm.array=dmPin(call(M.findByType,null,[C.MonComponent.type.object,int(0)]));
                        dm.count=dm.array?call(M.arrayLength,dm.array,[],'int'):0;
                        if(dm.count>1000)throw new Error('Unbounded script list refused');
                        dm.phase='scanning';return;
                    }
                    if(dm.phase==='scanning'){
                        const end=Date.now()+2;
                        for(let n=0;n<6&&dm.scanIndex<dm.count&&Date.now()<=end;n++){
                            const c=optArrayElement(dm.array,dm.scanIndex++);if(!c||!optExists(c)||!call(M.enabled,c,[],'bool'))continue;
                            if(!mpScriptField)mpScriptField=fieldFromName(C.MonComponent.handle,Memory.allocUtf8String('script'));
                            if(mpScriptField.isNull())throw new Error('No script field metadata');
                            const p=Memory.alloc(Process.pointerSize).writePointer(NULL);fieldGetValue(c.handle,mpScriptField,p);
                            if(p.readPointer().isNull())continue;
                            const instance=new Runtime.Object(p.readPointer());
                            if(mpString(call(M.monScriptName,instance),256)==='CheatMenu')dm.candidates.push(dmPin(c));
                        }
                        if(dm.scanIndex<dm.count)return;
                        if(dm.candidates.length!==1){dmFinish(dm.candidates.length?'ambiguous-native-menu':'no-active-native-cheat-menu',{matches:dm.candidates.length});return;}
                        dm.component=dm.candidates[0];const owner=call(M.componentTransform,dm.component);
                        dm.toggleT=dmPin(call(M.dmFindChild,owner,[str('CheatToggle')]));dm.panelT=dmPin(call(M.dmFindChild,owner,[str('CheatPanel')]));
                        if(!dm.toggleT||!dm.panelT){dmFinish('native-menu-ui-missing');return;}
                        dm.toggleGO=dmPin(call(M.componentGO,dm.toggleT));dm.panelGO=dmPin(call(M.componentGO,dm.panelT));
                        dm.toggleButton=dmPin(call(M.getComponent,dm.toggleGO,[C.Button.type.object]));
                        if(!dm.toggleButton){dmFinish('native-toggle-button-missing');return;}
                        log('DEV_MENU_FOUND '+JSON.stringify({script:'CheatMenu',nativeToggleVisible:call(M.activeHierarchy,dm.toggleGO,[],'bool'),panelActive:call(M.activeHierarchy,dm.panelGO,[],'bool')}));
                        if(!call(M.activeHierarchy,dm.toggleGO,[],'bool')){
                            // This method itself calls ReadCheat and refuses when the server's allowance is off.
                            call(M.dmScriptInvoke,dm.component,[str('OnRankHold')],'void');dm.gateHandlerInvoked=true;
                            log('DEV_MENU_NATIVE_HANDLER_RETURNED '+JSON.stringify({method:'OnRankHold',uiEffectNotYetVerified:true,accessFlagsModified:false}));
                        }
                        dm.phase='after-native-gate';dm.afterFrame=call(M.frame,null,[],'int')+1;dm.afterAt=now+100;return;
                    }
                    if(dm.phase==='after-native-gate'){
                        if(now<dm.afterAt||call(M.frame,null,[],'int')<dm.afterFrame)return;
                        if(!call(M.activeHierarchy,dm.toggleGO,[],'bool')&&!dm.probeAttempted){dmProbeGate(now);return;}
                        dmNativeOpen(now);return;
                    }
                    if(dm.phase==='probe-readback'){dmProbeReadback(now);return;}
                    if(dm.phase==='verifying'){
                        if(now<dm.verifyAt||call(M.frame,null,[],'int')<dm.verifyFrame)return;
                        if(!dmStillLive()){dmFinish('scene-or-component-changed');return;}
                        const audit=dmRenderAudit(),ok=audit.panelActive&&audit.toggleActive&&audit.canvasActive&&audit.width>0&&audit.height>0&&audit.renderedTexts>=3;
                        dmFinish(ok?'opened-native-menu':'native-panel-not-visibly-open',{render:audit});
                    }
                }catch(e){log('DEV_MENU_ERROR '+String(e&&e.stack||e));dmFinish('error-no-access-bypass',{error:String(e)});}
            }

            // Objective bot host: no direct network messages, teleport, input-lock or camera ownership writes.
            // This HOST never writes body/camera/locks. User-opted rescue Teleport is game-SDK-only with verified landing/readback.
            // The separate game-JS watchdog stops only our movement/hold if this Frida host disappears.
            const BOT_GAME_KEY='__fridmanObjectiveBotV1';
            const BOT_KEY_ONLY=false; // Default ordinary search until enough keys; optional explicit builder --key-only.
            const BOT_AUTO_MODE=true; // Explicit builder --auto-start, requested continuous mode; STOP disables it.
            const BOT_RESCUE_TELEPORT=true; // Latest user opt-in --rescue-teleport: SDK only, verified floor/clear capsule.
            const BOT_EXIT_OBSTACLE_TELEPORT=true; // Explicit --obstacle-teleport; original hazards, bounded forward exit hops only.
            const BOT_EXIT_FINISH_TELEPORT=true; // Explicit --finish-teleport: one verified hop to the true exit when a running finale monster is within3m of the player.
            const BOT_LIVE_TEST=false; // Enabled only by explicit local builder --live-test for a bounded validation deployment.
            const BOT_BOOTSTRAP_SOURCE="var previous=globalThis[__GLOBAL_KEY_JSON__];if(previous){if(previous.owner!==\"fridman-objective-bot-v1\"||typeof previous.Dispose!==\"function\")throw new Error(\"Foreign controller occupies reserved bot slot\");if(previous.Dispose()===false)throw new Error(\"Previous bot still owns unreleased controls/collisions\");}/* Pure objective/survival state machine. No Unity/native/network globals or permission/progression setters. */\nfunction fridmanCreateObjectiveController(d, options) {\n    'use strict';\n    const cfg=Object.assign({maxRunMs:720000,interactionMs:12000,holdMaxMs:9000,lockMaxMs:25000,\n        drawerAttempts:6,drawerPressGapMs:450,generatorAttempts:4,fleeReplanMs:1500,hideMaxMs:6000,stationaryMaxMs:7000,teleportRescue:false,exitObstacleTeleport:false,exitFinishTeleport:false},options||{});\n    // Leave time for the original 0.15s hide-exit animation; no timer may extend a hide above the user's cap.\n    cfg.hideMaxMs=Math.max(1000,Math.min(6000,Number(cfg.hideMaxMs)||6000));\n    cfg.stationaryMaxMs=Math.max(2500,Math.min(7000,Number(cfg.stationaryMaxMs)||7000));\n    cfg.holdMaxMs=Math.min(6500,cfg.holdMaxMs);\n    const st={active:false,mode:'OFF',reason:'ready',goal:null,run:0,seq:0,events:[],stats:null,started:0,\n        round:null,stage:null,mapVersion:null,character:null,skipped:{},attempts:{},deferred:{},revisits:{},wait:null,nextPress:0,\n        alignUntil:0,alignNext:0,alignTries:0,approachTries:0,reapproachAt:0,goalSince:0,progressAt:0,progressPoint:null,navRetries:0,\n        lastProgressLog:0,lease:0,focused:false,sandbox:false,disposed:false,lastSnapshot:null,flee:null,generatorFailures:0,\n        shelterContext:null,shelterCooldowns:{},controlGraceUntil:0,teleportWait:null,nextTeleportTry:0,teleportGraceUntil:0,lastPhase:null,lastGeneratorOn:false,obstacleWaitAt:0,lastObstacleEventAt:0,nextFinishTry:0};\n    function event(type,data){st.events.push({seq:++st.seq,type:type,at:d.now(),data:data||{}});if(st.events.length>48)st.events.shift();}\n    function mode(value,why){if(st.mode===value&&st.reason===why)return;st.mode=value;st.reason=why||'';event('STATE',{mode:value,reason:st.reason,goal:st.goal?st.goal.id:null});}\n    function release(){try{d.releaseHold();}finally{d.stopMove();}}\n    function stop(reason,success){\n        const was=st.active;let error=null;\n        if(reason==='player-downed-or-caught'&&st.flee&&st.flee.hideEntered&&st.flee.hideId){\n            st.shelterCooldowns[st.flee.hideId]=d.now()+60000;\n            event('HIDE_RISK_MEMORY',{id:st.flee.hideId,reason:'caught-during-owned-hide',cooldownMilliseconds:60000,notServerStealthProof:true});\n        }\n        st.active=false;\n        try{release();}catch(e){error=String(e);}\n        st.wait=null;st.goal=null;st.flee=null;st.teleportWait=null;st.alignUntil=0;st.cleanupError=error;\n        mode(success?'DONE':'OFF',reason||'stopped');\n        if(was||success||error)event(success?'RUN_COMPLETE':'STOPPED',{reason:reason,stats:st.stats,cleanupError:error});\n    }\n    function safeSnapshot(){const s=d.snapshot();st.lastSnapshot=s;return s;}\n    function invalid(s){\n        if(!s.available||!s.position)return 'objective-components-unavailable';\n        if(!st.focused)return 'app-not-focused';\n        if(st.sandbox)return 'exit-local-monster-before-bot';\n        if(s.unloading||s.loading)return 'stage-loading-or-unloading';\n        if(s.down||s.caught)return 'player-downed-or-caught';\n        if(!s.known)return 'waiting-for-server-state';\n        if(!s.threat||!s.threat.available)return 'pursuit-hud-unavailable';\n        if(s.stage==='seal')return 'raid-objective-not-keys-generator';\n        if(['hotel','backrooms','sanitarium'].indexOf(s.stage)<0)return 'unsupported-stage';\n        return '';\n    }\n    function begin(source){\n        if(st.disposed)return false;\n        if(st.active)return true;\n        const s=safeSnapshot(),bad=invalid(s)||(s.out||['search','boiler','chase'].indexOf(s.phase)<0?'start-on-active-floor':'');\n        if(bad){mode('OFF',bad);event('START_REFUSED',{reason:bad});return false;}\n        st.run++;st.stats={drawersRequested:0,drawerButtonPresses:0,drawerReapproaches:0,drawersConfirmed:0,keysFromOwnDrawers:0,teamKeysAtStart:s.found,\n            teamKeysObserved:s.found,doorRequested:0,doorConfirmed:false,generatorHolds:0,generatorRetries:0,generatorConfirmed:false,\n            holdsInterruptedByThreat:0,jumpsRequested:0,hidesEntered:0,hidesExited:0,pursuitsDetected:0,pursuitsLostConfirmed:0,escapePlans:0,ownEscapeConfirmed:false,waypointPlans:0,\n            teleportsRequested:0,teleportsConfirmed:0,teleportsFailed:0,dangerTeleportsRequested:0,stuckTeleportsRequested:0,exitObstacleTeleportsRequested:0,exitObstacleTeleportsConfirmed:0,exitObstacleTeleportsFailed:0,exitFinishProbes:0,exitFinishTeleportsRequested:0,exitFinishTeleportsConfirmed:0,exitFinishTeleportsFailed:0};\n        const shelterContext=[s.round,s.stage,s.mapVersion,s.character].join('|');\n        if(st.shelterContext!==shelterContext){st.shelterContext=shelterContext;st.shelterCooldowns={};}\n        st.lastPhase=s.phase;st.lastGeneratorOn=!!s.generatorOn;\n        st.teleportGraceUntil=cfg.teleportRescue===true&&(s.phase==='chase'||s.generatorOn)?d.now()+900:0;\n        st.controlGraceUntil=st.teleportGraceUntil;st.teleportWait=null;st.nextTeleportTry=0;st.obstacleWaitAt=0;st.lastObstacleEventAt=0;st.nextFinishTry=0;\n        st.started=d.now();st.round=s.round;st.stage=s.stage;st.mapVersion=s.mapVersion;st.character=s.character;\n        st.skipped={};st.attempts={};st.deferred={};st.revisits={};st.wait=null;st.goal=null;st.flee=null;st.generatorFailures=0;\n        st.alignTries=0;st.approachTries=0;st.nextPress=0;st.active=true;\n        st.arrivedGoal=null;st.arrivedAt=0;st.exitWaitAt=0;st.pauseAt=0;st.cleanupError=null;st.forceApproachUntil=0;\n        st.mobility={point:{x:s.position.x,z:s.position.z},since:d.now(),idleMs:0,recoveries:0,lastRecoveryAt:0};\n        mode('SELECT','started');event('STARTED',{source:source||'user',round:s.round,stage:s.stage,phase:s.phase,teamKeys:s.found,need:s.need,survivalFirst:true});\n        return true;\n    }\n    function setGoal(g,now){\n        d.stopMove();st.goal=g;st.wait=null;st.goalSince=now;st.progressAt=now;st.progressPoint=null;st.navRetries=0;st.bestRemaining=Infinity;st.bestWaypoint=null;st.jumpAttempts=0;\n        st.alignTries=0;st.alignUntil=0;st.alignNext=0;st.approachTries=0;st.reapproachAt=now+1000;\n        st.arrivedGoal=null;st.arrivedAt=0;st.exitWaitAt=0;st.forceApproachUntil=0;d.resetRoute();\n        if(g){st.stats.waypointPlans++;mode('GO '+g.kind.toUpperCase(),g.id);event('GOAL',{kind:g.kind,id:g.id});}\n    }\n    function abandon(reason){\n        const g=st.goal;d.stopMove();\n        if(g&&g.kind==='drawer'){\n            st.skipped[g.id]=reason;event('DRAWER_SKIPPED',{id:g.id,reason:reason});\n            if(!st.revisits[g.id])st.deferred[g.id]={at:d.now()+8000,reason:reason};\n            setGoal(null,d.now());return;\n        }\n        stop(reason,false);\n    }\n    function select(s,now){\n        let g=null;\n        for(const id of Object.keys(st.deferred))if(now>=st.deferred[id].at){\n            delete st.deferred[id];st.revisits[id]=(st.revisits[id]||0)+1;delete st.skipped[id];st.attempts[id]=0;\n            event('DRAWER_REVISIT',{id:id,pass:st.revisits[id]+1});\n        }\n        if(s.phase==='chase'||s.generatorOn){\n            if(!st.stats.generatorConfirmed){st.stats.generatorConfirmed=true;event('GENERATOR_CONFIRMED',{phase:s.phase,on:s.generatorOn,proof:s.generatorOn?'gen.on':'server-chase'});}\n            if(st.goal&&st.goal.kind==='exit')return;\n            g=d.goal('exit',s,st.skipped);\n        }else if(s.doorOpen||s.phase==='boiler'){\n            if(!st.stats.doorConfirmed){st.stats.doorConfirmed=true;event('DOOR_CONFIRMED',{phase:s.phase,open:s.doorOpen});}\n            if(st.goal&&st.goal.kind==='generator')return;\n            g=d.goal('generator',s,st.skipped);\n        }else if(s.phase==='search'&&s.need>0&&s.found>=s.need){\n            if(st.goal&&st.goal.kind==='door')return;\n            g=d.goal('door',s,st.skipped);\n        }else if(s.phase==='search'){\n            if(s.keyFilter&&s.keyFilter.onlyKeys){\n                if(!s.keyFilter.ready){if(st.goal)setGoal(null,now);d.stopMove();mode('WAIT KEYS',s.keyFilter.reason||'waiting-for-confirmed-key-locations');return;}\n                if(st.goal&&st.goal.kind==='drawer'&&(!s.drawerKeyAllowed||!s.drawerKeyAllowed(st.goal.id)))setGoal(null,now);\n            }\n            if(st.goal&&st.goal.kind==='drawer'&&s.drawerClosed(st.goal.id)&&!st.skipped[st.goal.id])return;\n            g=d.goal('drawer',s,st.skipped);\n            if(!g&&Object.keys(st.deferred).length){d.stopMove();mode('WAIT DRAWERS','bounded-cooldown-before-revisit');return;}\n            if(!g&&s.keyFilter&&s.keyFilter.onlyKeys){d.stopMove();mode('WAIT KEYS','no-reachable-confirmed-key-drawer');return;}\n        }else{stop('round-ended-without-confirmed-own-escape',false);return;}\n        if(!g){stop('no-reachable-'+(s.phase==='search'&&s.found<s.need?'closed-drawer':'objective'),false);return;}\n        if(g.kind==='drawer'&&s.keyFilter&&s.keyFilter.onlyKeys&&(!s.drawerKeyAllowed||!s.drawerKeyAllowed(g.id))){\n            if(st.goal)setGoal(null,now);d.stopMove();mode('WAIT KEYS','drawer-not-in-confirmed-key-list');return;\n        }\n        setGoal(g,now);\n    }\n    function observeDrawer(w,s){\n        // A wait exists ONLY after the adapter observed a fresh Begin, busy, and result=0 for this anchor.\n        if(w&&!w.confirmed&&s.drawerAnchor===w.id&&s.drawerResult>0){\n            w.confirmed=true;st.stats.drawersConfirmed++;\n            if(s.drawerResult===2)st.stats.keysFromOwnDrawers++;\n            event('DRAWER_CONFIRMED',{id:w.id,result:s.drawerResult,key:s.drawerResult===2,teamKeys:s.found,need:s.need});\n        }\n    }\n    function reapproach(s,now,reason){\n        if(!st.goal||st.approachTries>=4||typeof d.reapproach!=='function')return false;\n        if(!d.reapproach(st.goal,s))return false;\n        st.approachTries++;st.arrivedGoal=null;st.alignTries=0;st.alignUntil=0;st.alignNext=0;\n        st.reapproachAt=now+850;st.forceApproachUntil=now+2000;st.progressAt=now;st.progressPoint=null;d.resetRoute();\n        if(st.goal.kind==='drawer')st.stats.drawerReapproaches++;\n        event('INTERACTION_REAPPROACH',{id:st.goal.id,kind:st.goal.kind,attempt:st.approachTries,reason:reason});return true;\n    }\n    function retryGenerator(s,now,reason){\n        d.releaseHold();d.stopMove();st.wait=null;st.generatorFailures++;st.stats.generatorRetries++;\n        event('GENERATOR_RETRY',{reason:reason,consecutiveFailures:st.generatorFailures,maxFailures:cfg.generatorAttempts});\n        if(st.generatorFailures>=cfg.generatorAttempts){stop(reason,false);return;}\n        st.nextPress=now+700;st.arrivedAt=now;\n        reapproach(s,now,reason);mode('RETRY GENERATOR',reason);\n    }\n    function waitForResult(s,now){\n        const w=st.wait;if(!w)return false;d.stopMove();\n        if(w.kind==='drawer'){\n            observeDrawer(w,s);\n            if(s.drawerBusy){\n                if(now-w.at>6000&&!w.cancelAsked&&typeof d.cancelDrawer==='function'&&d.cancelDrawer(w.id,s)){\n                    w.cancelAsked=true;event('DRAWER_CANCEL_REQUESTED',{id:w.id,reason:'owned-camera-stationary-deadline',originalCancel:true});\n                }\n                if(now-w.at>7000)stop('drawer-camera-or-response-timeout',false);return true;\n            }\n            if(now-w.at<250)return true;\n            if(w.confirmed||!s.drawerClosed(w.id)){\n                st.skipped[w.id]='searched';delete st.deferred[w.id];setGoal(null,now);\n                if(cfg.teleportRescue===true)st.controlGraceUntil=Math.max(st.controlGraceUntil,now+650);\n                return false;\n            }\n            if(now-w.at<3000)return true;\n            event('DRAWER_NOT_CONFIRMED',{id:w.id,attempt:st.attempts[w.id]||0});st.wait=null;\n            if((st.attempts[w.id]||0)>=cfg.drawerAttempts)abandon('server-refused-or-unanswered');\n            else{st.arrivedAt=now;st.nextPress=now+cfg.drawerPressGapMs;reapproach(s,now,'unanswered-drawer');mode('USE DRAWER','bounded-retry');}\n            return true;\n        }\n        if(w.kind==='door'){\n            if(s.doorOpen||s.phase==='boiler'||s.generatorOn){\n                st.stats.doorConfirmed=true;event('DOOR_CONFIRMED',{open:s.doorOpen,phase:s.phase});setGoal(null,now);\n                if(cfg.teleportRescue===true)st.controlGraceUntil=Math.max(st.controlGraceUntil,now+650);\n                return false;\n            }\n            if(now-w.at>2000){\n                if(st.stats.doorRequested>=2){stop('door-not-confirmed-by-server',false);return true;}\n                st.wait=null;st.arrivedAt=now;st.nextPress=now+700;mode('USE DOOR','bounded-retry');\n            }\n            return true;\n        }\n        if(w.kind==='generator'){\n            if(s.generatorOn||s.phase==='chase'){\n                d.releaseHold();st.generatorFailures=0;st.stats.generatorConfirmed=true;\n                event('GENERATOR_CONFIRMED',{on:s.generatorOn,phase:s.phase,holdMilliseconds:now-w.at,proof:s.generatorOn?'gen.on':'server-chase'});\n                setGoal(null,now);return false;\n            }\n            if(now-w.at>cfg.holdMaxMs){retryGenerator(s,now,'generator-server-confirmation-timeout');return true;}\n            if(!s.holdTargetValid||s.locked){retryGenerator(s,now,'generator-target-reach-or-control-lost');return true;}\n            if(now-w.at>800&&!s.holding){retryGenerator(s,now,'generator-hold-not-accepted-or-interrupted');return true;}\n            // NO repeated downs/ups while a valid hold runs, including when its visual ring has filled.\n            const progress=Math.round(Math.max(0,Math.min(1,s.generatorHold))*10)*10;\n            mode('HOLD GENERATOR','server-progress '+progress+'%');return true;\n        }\n        return false;\n    }\n    function interact(s,now){\n        const g=st.goal;d.stopMove();\n        if(now-st.arrivedAt>cfg.interactionMs){abandon('ordinary-interaction-did-not-start');return;}\n        if(now<st.nextPress)return;\n        if(!d.canUse(g,s)){\n            if(st.mobility&&st.mobility.idleMs>=3500&&attemptTeleport('interaction-reposition',g,s,now))return;\n            // Do not press against an unoffered prop for 12 seconds. Reposition using collision-respecting SDK input.\n            if(st.mobility&&st.mobility.idleMs>4200&&now-st.mobility.lastRecoveryAt>1000){\n                st.mobility.lastRecoveryAt=now;\n                if(reapproach(s,now,'stationary-interaction-reposition')){st.mobility.recoveries++;return;}\n                if(typeof d.recoverNavigation==='function'&&d.recoverNavigation(g,s)){\n                    st.mobility.recoveries++;st.arrivedGoal=null;st.forceApproachUntil=now+2000;d.resetRoute();\n                    event('MOBILITY_RECOVERY',{id:g.id,kind:g.kind,reason:'interaction-not-offered',idleMs:st.mobility.idleMs});return;\n                }\n                if(st.mobility.idleMs>=cfg.stationaryMaxMs-300){abandon('interaction-stationary-deadline-no-safe-step');return;}\n            }\n            if(now>=st.reapproachAt&&st.alignTries>=2&&reapproach(s,now,'offered-target-or-facing-not-ready'))return;\n            if(now<st.alignUntil){d.faceStep(g,s);return;}\n            if(now>=st.alignNext&&st.alignTries<12){st.alignTries++;st.alignUntil=now+160;st.alignNext=now+380;d.faceStep(g,s);}\n            return;\n        }\n        st.alignUntil=0;st.nextPress=now+(g.kind==='drawer'?cfg.drawerPressGapMs:900);\n        if(g.kind==='generator'){\n            st.stats.generatorHolds++;\n            if(!d.holdDown(g,s)){retryGenerator(s,now,'ordinary-generator-hold-handler-refused');return;}\n            st.wait={kind:'generator',id:g.id,at:now};\n            event('GENERATOR_HOLD_REQUESTED',{id:g.id,ordinaryPointerHandler:true,continuous:true,serverRequiredSeconds:3});return;\n        }\n        if(g.kind==='exit')return;\n        const limit=g.kind==='drawer'?cfg.drawerAttempts:2;\n        st.attempts[g.id]=(st.attempts[g.id]||0)+1;\n        if(g.kind==='drawer')st.stats.drawerButtonPresses++;\n        const accepted=d.press(g,s);\n        if(!accepted){\n            event('INTERACTION_NOT_STARTED',{id:g.id,kind:g.kind,attempt:st.attempts[g.id],maxAttempts:limit});\n            if(st.attempts[g.id]>=3&&st.attempts[g.id]<limit&&attemptTeleport('interaction-reposition',g,s,now))return;\n            if(st.attempts[g.id]>=limit)abandon('ordinary-button-handler-did-not-start-action');return;\n        }\n        if(g.kind==='drawer')st.stats.drawersRequested++;else st.stats.doorRequested++;\n        st.wait={kind:g.kind,id:g.id,at:now,confirmed:false};\n        event(g.kind==='drawer'?'DRAWER_REQUESTED':'DOOR_REQUESTED',{id:g.id,ordinaryClickHandler:true,attempt:st.attempts[g.id]});\n    }\n    function use(g,s,now){\n        if(st.arrivedGoal!==g.id){st.arrivedGoal=g.id;st.arrivedAt=now;st.alignTries=0;st.reapproachAt=now+1000;}\n        mode('USE '+g.kind.toUpperCase(),g.id);interact(s,now);\n    }\n    function recoveryJump(g,s,now,reason){\n        const owner=st.flee||st;\n        if(!g||typeof d.tryJump!=='function'||(owner.jumpAttempts||0)>=2||now<(st.nextJumpAt||0)||s.locked||s.riding||s.down||s.caught||s.out||s.drawerBusy||s.hideBusy)return false;\n        if(!d.tryJump(g,s))return false;\n        owner.jumpAttempts=(owner.jumpAttempts||0)+1;st.nextJumpAt=now+2200;st.stats.jumpsRequested++;\n        event('JUMP_REQUESTED',{id:g.id,kind:g.kind,attempt:owner.jumpAttempts,ordinarySDKJump:true,reason:reason,actualAirborneStillRequired:true});return true;\n    }\n    function observeMobility(s,now){\n        const m=st.mobility,p=s.position;if(!m||!p)return;\n        // A turn or +/-0.2m collision jitter is not leaving a place. This clock survives route replans.\n        if(Math.hypot(p.x-m.point.x,p.z-m.point.z)>0.65){m.point={x:p.x,z:p.z};m.since=now;}\n        m.idleMs=Math.max(0,now-m.since);\n    }\n    function closeTeleportThreat(s){\n        const t=s.threat,all=t&&t.positions||[];\n        if(cfg.teleportRescue!==true||!t||!t.available||!(t.pursued||t.leaving>0)||!all.length||all.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.z)))return null;\n        const nearest=Math.min(...all.map(p=>Math.hypot(p.x-s.position.x,p.z-s.position.z)));\n        return nearest<=5?nearest:null;\n    }\n    function attemptTeleport(reason,g,s,now){\n        const finishing=reason==='exit-finish';\n        if(cfg.teleportRescue!==true||typeof d.tryTeleport!=='function'||st.teleportWait||now<(finishing?st.nextFinishTry:st.nextTeleportTry)||\n            s.locked||s.riding||s.drawerBusy||s.hideBusy||now<st.teleportGraceUntil||\n            (reason!=='danger'&&(!g||now<st.controlGraceUntil)))return false;\n        if(reason==='exit-obstacle'&&(cfg.exitObstacleTeleport!==true||!g||g.kind!=='exit'||s.phase!=='chase'||!s.generatorOn||st.stats.exitObstacleTeleportsRequested>=12))return false;\n        if(finishing&&(cfg.exitFinishTeleport!==true||cfg.exitObstacleTeleport!==true||!g||g.kind!=='exit'||s.phase!=='chase'||!s.generatorOn||st.stats.exitFinishTeleportsRequested>=1||st.stats.exitFinishProbes>=6))return false;\n        if(reason!=='danger'&&reason!=='exit-obstacle'&&!finishing&&g&&(g.rescueTeleports||0)>=2)return false;\n        if(finishing){st.nextFinishTry=now+500;st.stats.exitFinishProbes++;}else st.nextTeleportTry=now+750;\n        release();\n        const request=d.tryTeleport(reason,g,s);\n        if(!request||request.requested!==true){\n            if(!st.lastTeleportRefusal||now-st.lastTeleportRefusal>3000){st.lastTeleportRefusal=now;event('TELEPORT_REFUSED',{kind:reason,id:g?g.id:null,reason:request&&request.reason||'no-safe-teleport-destination'});}return false;\n        }\n        if(reason!=='danger'&&reason!=='exit-obstacle'&&!finishing&&g)g.rescueTeleports=(g.rescueTeleports||0)+1;\n        st.teleportWait=request;st.stats.teleportsRequested++;\n        if(reason==='danger')st.stats.dangerTeleportsRequested++;else if(reason==='exit-obstacle')st.stats.exitObstacleTeleportsRequested++;else if(finishing)st.stats.exitFinishTeleportsRequested++;else st.stats.stuckTeleportsRequested++;\n        st.wait=null;st.alignUntil=0;\n        event('TELEPORT_REQUESTED',{id:request.id,kind:reason,goal:request.goal?{id:request.goal.id,kind:request.goal.kind}:null,\n            from:request.from,to:request.to,obstacle:request.obstacle||null,finish:request.finish||null,ordinarySDKTeleport:true,localArrivalStillRequired:true,pursuitLossStillRequired:!!st.flee});\n        mode('TELEPORT WAIT','waiting-for-observed-SDK-arrival');return true;\n    }\n    function waitForTeleport(s,now){\n        const w=st.teleportWait;if(!w)return false;d.stopMove();\n        const a=s.rescueTeleport&&s.rescueTeleport.last,match=a&&a.id===w.id;\n        if(match&&a.state==='confirmed'){\n            st.stats.teleportsConfirmed++;if(w.reason==='exit-obstacle')st.stats.exitObstacleTeleportsConfirmed++;else if(w.reason==='exit-finish')st.stats.exitFinishTeleportsConfirmed++;\n            event('TELEPORT_CONFIRMED',{id:w.id,kind:w.reason,proof:'local-body-arrived-after-SDK-Teleport',\n                from:a.from,to:a.to,observed:a.observed,displacementMetres:a.displacementMetres,milliseconds:a.milliseconds,\n                obstacle:w.obstacle||null,finish:w.finish||null,serverAcknowledgement:false,pursuitLossStillRequired:!!st.flee});\n            const f=st.flee;\n            if(f){\n                if(w.reason==='danger'&&f.suspended&&f.suspended.kind==='drawer'&&w.goal&&w.goal.kind==='drawer'&&\n                    s.phase==='search'&&s.found<s.need&&s.drawerClosed(w.goal.id)&&\n                    !(s.keyFilter&&s.keyFilter.onlyKeys&&(!s.drawerKeyAllowed||!s.drawerKeyAllowed(w.goal.id)))){\n                    f.suspended=w.goal;event('RESCUE_RETARGETED_DRAWER',{id:w.goal.id,ordinarySearchOnlyAfterGameLoss:true});\n                }\n                f.goal=w.reason==='stuck-escape'&&w.goal&&w.goal.kind==='hide'?w.goal:null;\n                if(f.goal){f.goal.point={x:a.to.x,y:a.to.y-0.1,z:a.to.z};delete f.goal.safePoints;delete f.goal.detour;}\n                f.nextPlanAt=now;f.goalAt=now;f.detourUntil=0;f.blockedAt=0;f.direction=null;f.recent=[];\n                f.progressAt=now;f.progressPoint={x:s.position.x,z:s.position.z};\n            }\n            st.teleportWait=null;st.progressAt=now;st.progressPoint={x:s.position.x,z:s.position.z};\n            st.arrivedGoal=null;st.arrivedAt=now;st.forceApproachUntil=0;st.controlGraceUntil=now+450;\n            if(w.reason!=='exit-obstacle'&&w.reason!=='exit-finish'&&st.goal&&w.goal&&st.goal.id===w.goal.id){st.goal.point={x:a.to.x,y:a.to.y-0.1,z:a.to.z};delete st.goal.detour;}\n            d.resetRoute();mode(st.flee?'FLEE':'SELECT','sdk-teleport-arrival-observed');return true;\n        }\n        if((match&&a.state==='failed')||now-w.at>1500){\n            st.stats.teleportsFailed++;if(w.reason==='exit-obstacle')st.stats.exitObstacleTeleportsFailed++;else if(w.reason==='exit-finish')st.stats.exitFinishTeleportsFailed++;event('TELEPORT_NOT_CONFIRMED',{id:w.id,kind:w.reason,reason:match?a.reason:'teleport-readback-timeout'});\n            st.teleportWait=null;st.nextTeleportTry=now+2500;if(w.reason==='exit-finish')st.nextFinishTry=now+2500;d.resetRoute();\n            if(st.flee){st.flee.goal=null;st.flee.nextPlanAt=now;st.flee.detourUntil=0;}\n            mode(st.flee?'FLEE':'SELECT','sdk-teleport-not-confirmed');return true;\n        }\n        mode('TELEPORT WAIT','waiting-for-observed-SDK-arrival');return true;\n    }\n    function exitObstacle(g,s,now){\n        if(cfg.exitObstacleTeleport!==true||cfg.teleportRescue!==true||typeof d.exitObstacleAhead!=='function'||!g||g.kind!=='exit'||s.phase!=='chase'||!s.generatorOn||s.inExit||\n            now<st.controlGraceUntil||now<st.teleportGraceUntil||st.stats.exitObstacleTeleportsRequested>=12)return false;\n        const p=d.exitObstacleAhead(g,s);\n        if(!p||!p.needed){st.obstacleWaitAt=0;return false;}\n        if(!st.lastObstacleEventAt||now-st.lastObstacleEventAt>=1800){st.lastObstacleEventAt=now;event('EXIT_OBSTACLE_DETECTED',{reason:p.reason,firstHazardMetres:p.firstHazardMetres,hazardCount:p.hazardCount,safeCandidateCount:(p.candidates||[]).length,originalExitGoalRetained:true});}\n        if(!(p.candidates&&p.candidates.length))return false;\n        // Do not walk into the next trap while the existing2.5s SDK cooldown expires.\n        // This wait has a fixed deadline; a refusal never starts an endless standing/replan loop.\n        const cooldown=s.rescueTeleport&&Number(s.rescueTeleport.cooldownRemainingMs)||0;\n        if(cooldown>0||now<st.nextTeleportTry){\n            // Real SMART6: waiting with a hazard still2.4m away wasted the remaining escape lead.\n            // Keep ordinary forward running until an expanded hazard is actually within0.9m.\n            if(!Number.isFinite(p.firstHazardMetres)||p.firstHazardMetres>0.9){st.obstacleWaitAt=0;return false;}\n            if(!st.obstacleWaitAt)st.obstacleWaitAt=now;\n            if(now-st.obstacleWaitAt<=2600){d.stopMove();mode('WAIT OBSTACLE','bounded-forward-hop-cooldown');return true;}\n            return false;\n        }\n        if(attemptTeleport('exit-obstacle',g,s,now)){st.obstacleWaitAt=0;return true;}\n        return false;\n    }\n    function exitFinish(g,s,now){\n        if(cfg.exitFinishTeleport!==true||cfg.exitObstacleTeleport!==true||cfg.teleportRescue!==true||!g||g.kind!=='exit'||\n            s.phase!=='chase'||!s.generatorOn||s.inExit||!s.position||!g.point||st.stats.exitFinishTeleportsRequested>=1||st.stats.exitFinishProbes>=6||\n            now<st.controlGraceUntil||now<st.teleportGraceUntil||now<st.nextFinishTry)return false;\n        const t=s.finaleThreat;\n        if(!t||!t.available||!t.running||t.context!==[s.round,s.stage,s.mapVersion,s.character].join('|')||!Number.isFinite(t.at)||now<t.at||now-t.at>250||\n            !Array.isArray(t.positions)||!t.positions.length||t.positions.length>32||t.positions.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.z)))return false;\n        const nearest=Math.min(...t.positions.map(p=>Math.hypot(p.x-s.position.x,p.z-s.position.z)));\n        if(nearest>3)return false; // User means MONSTER\u2192PLAYER distance, not player\u2192finish distance.\n        const cooldown=s.rescueTeleport&&Number(s.rescueTeleport.finishCooldownRemainingMs)||0;\n        if(cooldown>0)return false; // Keep escaping while the bounded SDK interval expires.\n        return attemptTeleport('exit-finish',g,s,now);\n    }\n    function survival(s,now){\n        const t=s.threat;\n        if(s.phase==='chase'||s.generatorOn){\n            if(cfg.exitFinishTeleport===true){\n                const exit=st.goal&&st.goal.kind==='exit'?st.goal:d.goal('exit',s,st.skipped);\n                if(exitFinish(exit,s,now))return true;\n                // The new finale policy is monster<=3m\u2192real finish, not the earlier5m\u2192far drawer.\n                // Pre-finale search/boiler rescue remains unchanged. Unsafe finish continues real running.\n            }else if(closeTeleportThreat(s)!==null&&attemptTeleport('danger',null,s,now))return true;\n            if(st.flee){event('PURSUIT_TO_FINALE',{proof:'server-finale-not-pursuit-loss'});st.flee=null;setGoal(null,now);}return false;\n        }\n        if(!st.flee&&(t.pursued||t.leaving>0)){\n            const old=st.goal,w=st.wait;release();if(w&&w.kind==='generator')st.stats.holdsInterruptedByThreat++;\n            st.flee={at:now,lossBaseline:t.lossSerial,suspended:old,drawerWait:w&&w.kind==='drawer'?w:null,\n                goal:null,goalAt:0,nextPlanAt:0,progressAt:now,progressPoint:{x:s.position.x,z:s.position.z},lastLog:0,plans:0,lockAt:0,\n                recent:[],avoidFirsts:[],positions:[],positionsAt:0,direction:null,lastRecoveryAt:0,detourUntil:0,blockedAt:0,\n                shelterSkipped:st.shelterCooldowns,hideEntered:false,hideId:null,hideSince:0,hideApproachSince:0,hideAlignAt:0,hideTries:0,\n                hideRiskSample:null,hideRisk:null,urgentHideExit:false,teleportDangerExit:false,\n                lossAccepted:false,exitAsked:false,exitRequestAt:0,deadlineBlockedAt:0};\n            st.wait=null;st.goal=null;st.alignUntil=0;st.stats.pursuitsDetected++;d.resetRoute();\n            event('PURSUIT_DETECTED',{source:'NoticeFlash.Chased',ghosts:t.ghosts,leaving:t.leaving,suspended:old?{kind:old.kind,id:old.id}:null,holdReleased:!!(w&&w.kind==='generator')});\n        }\n        const f=st.flee;if(!f)return false;\n        if(t.positions&&t.positions.length){f.positions=t.positions;f.positionsAt=now;}\n        else if(now-f.positionsAt>2500)f.positions=[]; // Do not steer forever around a ghost's ancient location.\n        for(const id of Object.keys(f.shelterSkipped))if(f.shelterSkipped[id]!==true&&now>=f.shelterSkipped[id])delete f.shelterSkipped[id];\n        observeDrawer(f.drawerWait,s);\n        if(f.lossAccepted&&(t.pursued||t.leaving>0)){\n            f.lossAccepted=false;f.lossBaseline=t.lossSerial;\n            event('PURSUIT_REACQUIRED',{source:'NoticeFlash.Chased',ghosts:t.ghosts});\n        }\n        if(!f.lossAccepted&&t.lostConfirmed&&t.lossSerial>f.lossBaseline&&!t.pursued&&!t.leaving){\n            st.stats.pursuitsLostConfirmed++;f.lossAccepted=true;\n            event('PURSUIT_LOST_CONFIRMED',{proof:t.lossProof||'NoticeFlash.Lost/LostText',lossSerial:t.lossSerial,fleeMilliseconds:now-f.at,plans:f.plans});\n        }\n        const closeForTeleport=closeTeleportThreat(s);\n        if(closeForTeleport!==null){\n            if(s.hideBusy&&s.hideOwned){f.urgentHideExit=true;f.teleportDangerExit=true;f.hideRisk={nearestMetres:closeForTeleport,closingMetresPerSecond:0};}\n            if(s.drawerBusy&&f.drawerWait&&!f.drawerWait.cancelAsked&&typeof d.cancelDrawer==='function'&&d.cancelDrawer(f.drawerWait.id,s,'bot-danger-teleport')){\n                f.drawerWait.cancelAsked=true;event('DRAWER_CANCEL_REQUESTED',{id:f.drawerWait.id,reason:'close-pursuer-before-rescue-teleport',originalCancel:true});\n                mode('FLEE WAIT','ordinary-owned-drawer-cancel-before-teleport');return true;\n            }\n        }\n        if(s.hideBusy){\n            d.stopMove();\n            if(s.hideOwned){\n                if(!f.hideSince)f.hideSince=Number(s.hideOwnedAt)||now;\n                const age=now-f.hideSince,deadline=age>=cfg.hideMaxMs;\n                // Local grid cover did not always prevent a witnessed entry in live tests. A still-active\n                // rendered pursuer closing on our settled hide is a reason to leave EARLY, not to stand\n                // at its door until six seconds. This is risk estimation, never fabricated game loss.\n                const positions=t.positions||[];\n                if(s.hideSettled===true&&age>=1100&&t.pursued&&positions.length){\n                    const nearest=Math.min(...positions.map(p=>Math.hypot(p.x-s.position.x,p.z-s.position.z)));\n                    const prior=f.hideRiskSample,elapsed=prior?now-prior.at:0;\n                    const closing=prior&&elapsed>=200?Math.max(0,(prior.metres-nearest)*1000/elapsed):0;\n                    f.hideRisk={nearestMetres:nearest,closingMetresPerSecond:closing};\n                    if(nearest<6.5||(nearest<10&&closing>0.6&&nearest-closing*1.2<7))f.urgentHideExit=true;\n                    if(!prior||elapsed>=250)f.hideRiskSample={at:now,metres:nearest};\n                }\n                const exitReason=deadline?'six-second-hide-budget':f.lossAccepted?'game-confirmed-pursuit-loss':f.teleportDangerExit?'close-pursuer-before-rescue-teleport':'pursuer-closing-on-owned-hide';\n                if((deadline||f.lossAccepted||f.urgentHideExit)&&!f.exitAsked&&now-f.exitRequestAt>=250&&typeof d.leaveHide==='function'){\n                    f.exitRequestAt=now;\n                    if(d.leaveHide(s)){\n                        f.exitAsked=true;if(f.hideId)f.shelterSkipped[f.hideId]=Math.max(Number(f.shelterSkipped[f.hideId])||0,now+(f.urgentHideExit?60000:16000));\n                        event('HIDE_EXIT_REQUESTED',{id:s.hideAnchor,ordinaryOfferedOutButton:true,reason:exitReason,hideMilliseconds:age,lossStillRequired:!f.lossAccepted,risk:f.urgentHideExit?f.hideRisk:null});\n                    }else if((deadline||f.urgentHideExit)&&now-f.deadlineBlockedAt>1000){\n                        f.deadlineBlockedAt=now;event(deadline?'HIDE_EXIT_DEADLINE_BLOCKED':'HIDE_RISK_EXIT_BLOCKED',{id:s.hideAnchor,hideMilliseconds:age,reason:'original-out-button-or-other-input-owner-not-ready'});\n                    }\n                }\n                mode(f.exitAsked?'LEAVE HIDE':(deadline||f.urgentHideExit)?'LEAVE HIDE WAIT':'HIDE WAIT',deadline?'hide-time-budget-exit':f.urgentHideExit?'pursuer-closing-on-owned-hide':f.lossAccepted?'game-confirmed-pursuit-loss':'bounded-hide-wait-for-game-loss');\n            }else mode(f.lossAccepted?'WAIT USER HIDE EXIT':'HIDE WAIT','user-owned-hiding-view-not-overridden');\n            return true;\n        }\n        if(f.hideEntered||f.exitAsked){\n            const exited=f.exitAsked;\n            if(f.hideId)f.shelterSkipped[f.hideId]=Math.max(Number(f.shelterSkipped[f.hideId])||0,now+16000);\n            if(exited){st.stats.hidesExited++;event('HIDE_EXIT_CONFIRMED',{id:f.hideId,hideMilliseconds:now-f.hideSince,originalBusyCleared:true,lossStillRequired:!f.lossAccepted});}\n            else event('HIDE_ENDED_BEFORE_LOSS',{id:f.hideId,proof:'original-hide-no-longer-busy'});\n            f.hideEntered=false;f.hideSince=0;f.exitAsked=false;f.goal=null;f.nextPlanAt=now;f.detourUntil=0;\n            f.hideRiskSample=null;f.hideRisk=null;f.urgentHideExit=false;f.teleportDangerExit=false;f.blockedAt=0;\n            // Keep the true stationary clock. Only defer collision recovery while the first normal\n            // egress input is being offered after our owned camera released; hiding itself is not a wall.\n            f.progressAt=now;f.progressPoint={x:s.position.x,z:s.position.z};st.controlGraceUntil=now+650;d.resetRoute();\n        }\n        if(f.lossAccepted&&!t.pursued&&!t.leaving){\n            const g=f.suspended;\n            if(f.drawerWait&&(f.drawerWait.confirmed||!s.drawerClosed(f.drawerWait.id)))st.skipped[f.drawerWait.id]='searched';\n            st.flee=null;setGoal(null,now);st.nextPress=now+350;\n            const relevant=g&&((g.kind==='drawer'&&s.phase==='search'&&s.found<s.need&&s.drawerClosed(g.id)&&!st.skipped[g.id])||\n                (g.kind==='door'&&s.phase==='search'&&!s.doorOpen&&s.found>=s.need)||(g.kind==='generator'&&s.phase==='boiler'&&!s.generatorOn));\n            if(relevant){setGoal(g,now);event('OBJECTIVE_RESUMED',{id:g.id,kind:g.kind,after:'game-confirmed-pursuit-loss'});}return false;\n        }\n        if(s.locked||s.riding||s.drawerBusy){\n            d.stopMove();if(!f.lockAt)f.lockAt=now;f.progressAt=now;f.progressPoint={x:s.position.x,z:s.position.z};st.controlGraceUntil=now+450;\n            if(f.drawerWait&&s.drawerBusy&&now-f.drawerWait.at>6000&&!f.drawerWait.cancelAsked&&typeof d.cancelDrawer==='function'&&d.cancelDrawer(f.drawerWait.id,s)){\n                f.drawerWait.cancelAsked=true;event('DRAWER_CANCEL_REQUESTED',{id:f.drawerWait.id,reason:'survival-camera-deadline',originalCancel:true});\n            }\n            if(now-f.lockAt>cfg.lockMaxMs)stop('escape-blocked-by-ordinary-input-lock',false);\n            else mode('FLEE WAIT','game-camera-or-input-lock');return true;\n        }\n        f.lockAt=0;const p=s.position;\n        if(closeForTeleport!==null&&attemptTeleport('danger',null,s,now))return true;\n        if(Math.hypot(p.x-f.progressPoint.x,p.z-f.progressPoint.z)>0.55){\n            f.direction={x:p.x-f.progressPoint.x,z:p.z-f.progressPoint.z};f.progressPoint={x:p.x,z:p.z};f.progressAt=now;f.avoidFirsts=[];\n        }\n        let stuck=now>=st.controlGraceUntil&&(now-f.progressAt>950||(f.blockedAt&&now-f.blockedAt>650)||(st.mobility&&st.mobility.idleMs>4200));\n        if(now>=st.controlGraceUntil&&(now-f.progressAt>2200||st.mobility&&st.mobility.idleMs>=3500)&&attemptTeleport('stuck-escape',f.goal||f.suspended,s,now))return true;\n        if(stuck&&f.goal&&now-f.lastRecoveryAt>1000){\n            f.lastRecoveryAt=now;\n            const detour=typeof d.recoverNavigation==='function'&&d.recoverNavigation(f.goal,s);\n            if(detour){\n                f.detourUntil=now+1900;f.nextPlanAt=f.detourUntil;f.progressAt=now;f.blockedAt=0;\n                if(st.mobility)st.mobility.recoveries++;\n                event('FLEE_RECOVERY',{id:f.goal.id,reason:'no-real-displacement',ordinaryCollisionDetour:true,idleMs:st.mobility?st.mobility.idleMs:null});\n            }else if(recoveryJump(f.goal,s,now,'escape-movement-blocked')){f.detourUntil=now+850;f.nextPlanAt=f.detourUntil;f.progressAt=now;}\n            else{\n                if(f.goal.firstCell!=null){f.avoidFirsts.push(f.goal.firstCell);if(f.avoidFirsts.length>4)f.avoidFirsts.shift();}\n                if(f.goal.kind==='hide')f.shelterSkipped[f.goal.id]=now+10000;\n                f.nextPlanAt=now;f.detourUntil=0;\n            }\n        }\n        if(typeof d.offeredHide==='function'&&now>=st.nextPress){\n            const h=d.offeredHide(s,f.shelterSkipped);\n            if(h&&!(f.shelterSkipped[h.id])&&(!f.goal||f.goal.id!==h.id)){\n                f.goal=h;f.goalAt=now;f.nextPlanAt=now+700;f.detourUntil=0;f.hideAlignAt=0;f.hideTries=0;f.hideApproachSince=0;\n                event('OPPORTUNISTIC_HIDE',{id:h.id,reason:'safe-original-hiding-button-already-offered'});\n            }\n        }\n        const keepDetour=now<f.detourUntil,keepShelter=f.goal&&f.goal.kind==='hide'&&now-f.goalAt<7000;\n        if((!f.goal||(!keepShelter&&now-f.goalAt>=cfg.fleeReplanMs)||(stuck&&!(f.goal&&f.goal.offered)))&&!keepDetour&&now>=f.nextPlanAt){\n            const g=d.escapeGoal(s,{positions:f.positions,positionsAt:f.positionsAt,recent:f.recent,direction:f.direction,stuck:stuck,avoidFirsts:f.avoidFirsts,shelterSkipped:f.shelterSkipped});\n            f.nextPlanAt=now+700;\n            if(g){\n                if(!f.goal||g.id!==f.goal.id){f.hideAlignAt=0;f.hideTries=0;f.hideApproachSince=0;}\n                f.goal=g;f.goalAt=now;f.plans++;st.stats.escapePlans++;f.recent.push(g.cell);if(f.recent.length>10)f.recent.shift();d.resetRoute();\n                event('ESCAPE_ROUTE',{id:g.id,kind:g.kind,cell:g.cell,plan:f.plans,point:g.point,occluded:g.occluded,clearance:g.clearance,trapped:g.trapped,emergencyShelter:!!g.emergencyShelter,closeThreatEgress:!!g.closeThreatEgress,egressFromMetres:g.egressFromMetres,shelters:g.shelterOptions,threats:f.positions,reason:stuck?'movement-blocked':'survival-priority'});\n            }else{if(st.mobility&&st.mobility.idleMs>=1800&&attemptTeleport('stuck-escape',f.suspended,s,now))return true;d.stopMove();mode('FLEE','no-clear-route-yet');return true;}\n        }\n        if(!f.goal){d.stopMove();mode('FLEE','replanning-safe-egress');return true;}\n        const shelter=f.goal.kind==='hide';\n        function enterShelter(){\n            if(typeof d.safeToHide!=='function'||!d.safeToHide(f.goal,s))return false;\n            if(d.canUse(f.goal,s)&&now>=st.nextPress){\n                st.nextPress=now+450;\n                if(d.press(f.goal,s)){\n                    f.hideEntered=true;f.hideId=f.goal.id;f.hideSince=now;f.exitAsked=false;f.exitRequestAt=0;f.hideRiskSample=null;f.hideRisk=null;f.urgentHideExit=false;st.stats.hidesEntered++;\n                    event('HIDE_ENTERED',{id:f.hideId,ordinaryOfferedButton:true,emergency:!!f.goal.emergencyShelter,maxHoldMilliseconds:cfg.hideMaxMs,serverLossStillRequired:true});\n                    f.goal=null;mode('HIDE WAIT','ordinary-hiding-view-started');return true;\n                }\n            }\n            return false;\n        }\n        if(shelter&&enterShelter())return true;\n        const n=d.navigate(f.goal,s);\n        if(n.state==='blocked'&&attemptTeleport('stuck-escape',f.goal,s,now))return true;\n        if(n.steeringBlocked||n.state==='blocked'){if(!f.blockedAt)f.blockedAt=now;}else f.blockedAt=0;\n        if(shelter&&n.state==='arrived'){\n            d.stopMove();\n            if(!d.safeToHide(f.goal,s)){f.shelterSkipped[f.goal.id]=now+8000;f.goal=null;f.nextPlanAt=now;mode('FLEE','hide-entry-not-out-of-sight');return true;}\n            if(!f.hideApproachSince)f.hideApproachSince=now;\n            if(now-f.hideApproachSince>2600){\n                f.shelterSkipped[f.goal.id]=now+12000;event('HIDE_NOT_OFFERED',{id:f.goal.id,reason:'bounded-entry-alignment'});f.goal=null;f.nextPlanAt=now;return true;\n            }\n            if(now-f.hideAlignAt>=900&&f.hideTries<2&&typeof d.reapproach==='function'&&d.reapproach(f.goal,s)){\n                f.hideTries++;f.hideAlignAt=now;d.resetRoute();\n            }else if(now-f.hideAlignAt>180)d.faceStep(f.goal,s);\n            mode('FLEE','aligning-to-offered-hiding-button');return true;\n        }\n        if(n.state==='arrived'||n.state==='blocked'){f.goalAt=Math.min(f.goalAt,now-cfg.fleeReplanMs);f.nextPlanAt=Math.min(f.nextPlanAt,now+500);if(n.state!=='moving')d.stopMove();}\n        if(now-f.lastLog>1800){f.lastLog=now;event('FLEE_SAMPLE',{x:p.x,z:p.z,pursued:!!t.pursued,leaving:t.leaving,awaitingGameLoss:true,goal:f.goal.id,remaining:n.remaining,waypoint:n.waypoint,idleMs:st.mobility?st.mobility.idleMs:null});}\n        mode('FLEE',t.pursued?'monster-pursuing-local-player':'awaiting-original-pursuit-end-moving');return true;\n    }\n    function tick(host){\n        if(st.disposed)return;\n        const now=d.now();st.lease=now;st.focused=host.focused===true;st.sandbox=!!host.sandbox;\n        try{\n            if(host.stop){stop(host.stop,false);return;}\n            if(st.faulted&&!host.start)return;\n            if(host.start){st.faulted=false;begin(host.source||'user');}\n            const s=safeSnapshot();if(!st.active)return;\n            st.stats.teamKeysObserved=Math.max(st.stats.teamKeysObserved,Number(s.found)||0);\n            if(s.round!==st.round){stop('round-changed',false);return;}\n            if(s.stage!==st.stage||s.mapVersion!==st.mapVersion){stop('stage-or-scene-changed',false);return;}\n            if(s.character!==st.character){stop('local-character-replaced',false);return;}\n            if(s.ownEscape&&!s.down&&!s.caught){st.stats.ownEscapeConfirmed=true;stop('own-escape-confirmed',true);return;}\n            const bad=invalid(s);if(bad){stop(bad,false);return;}\n            if(s.out){stop('player-left-active-round',false);return;}\n            if(now-st.started>cfg.maxRunMs){stop('bounded-run-timeout',false);return;}\n            // A successful original generator hold is intentional stationary work, not a navigation stall.\n            // The game's finale CoPlace yields a frame before its own Teleport/lock: never race that placement.\n            if(st.lastPhase!==s.phase||st.lastGeneratorOn!==!!s.generatorOn){\n                st.lastPhase=s.phase;st.lastGeneratorOn=!!s.generatorOn;\n                if(cfg.teleportRescue===true&&(s.phase==='chase'||s.generatorOn)){\n                    st.teleportGraceUntil=Math.max(st.teleportGraceUntil,now+900);\n                    st.controlGraceUntil=Math.max(st.controlGraceUntil,st.teleportGraceUntil);\n                    event('RESCUE_TRANSITION_GRACE',{milliseconds:900,reason:'original-finale-placement',phase:s.phase,generatorOn:!!s.generatorOn});\n                }\n            }\n            // Survival preempts objectives AND pending generator/drawer waits; NEVER clears a game-owned lock.\n            observeMobility(s,now);\n            if(waitForTeleport(s,now))return;\n            if(survival(s,now))return;\n            if(st.wait&&waitForResult(s,now))return;\n            if(!st.active)return;\n            if(s.locked||s.riding||s.drawerBusy){\n                d.stopMove();if(!st.pauseAt)st.pauseAt=now;\n                if(now-st.pauseAt>cfg.lockMaxMs)stop('ordinary-input-lock-timeout',false);\n                else mode('PAUSED','ordinary-game-input-lock');return;\n            }\n            if(st.pauseAt){st.progressAt=now;st.progressPoint=null;st.pauseAt=0;st.controlGraceUntil=now+450;}\n            select(s,now);if(!st.active||!st.goal)return;\n            const g=st.goal;\n            if(g.kind==='exit'&&s.inExit){\n                d.stopMove();mode('WAIT EXIT','waiting-for-own-server-escape');if(!st.exitWaitAt)st.exitWaitAt=now;\n                if(now-st.exitWaitAt>6500)stop('elevator-entered-but-escape-not-confirmed',false);return;\n            }\n            if(exitFinish(g,s,now))return;\n            if(exitObstacle(g,s,now))return;\n            if(g.kind!=='exit'&&(d.canUse(g,s)||(now>=(st.forceApproachUntil||0)&&d.nearTarget(g,s)))){use(g,s,now);return;}\n            const navigation=d.navigate(g,s);\n            if(navigation.state==='blocked'){\n                if(cfg.teleportRescue===true&&now<Math.max(st.controlGraceUntil,st.teleportGraceUntil)){d.stopMove();mode('WAIT TRANSITION','original-control-release-before-route-recovery');return;}\n                if(attemptTeleport('route-unreachable',g,s,now))return;abandon(navigation.reason||'no-safe-route');return;\n            }\n            if(navigation.state==='arrived'){\n                d.stopMove();\n                if(g.kind==='exit'){\n                    mode('WAIT EXIT','at-elevator-target');if(!st.exitWaitAt)st.exitWaitAt=now;\n                    if(now-st.exitWaitAt>6500)stop('elevator-target-without-server-escape',false);return;\n                }\n                use(g,s,now);return;\n            }\n            st.arrivedGoal=null;const p=s.position;\n            // Side-to-side collision jitter is NOT progress. Measure decreasing remaining route length / waypoint advance.\n            if(st.bestWaypoint!==navigation.waypoint||navigation.remaining<st.bestRemaining-0.22){\n                st.bestWaypoint=navigation.waypoint;st.bestRemaining=navigation.remaining;st.progressPoint={x:p.x,z:p.z};st.progressAt=now;\n            }\n            if((now-st.progressAt>2200||now>=st.controlGraceUntil&&st.mobility&&st.mobility.idleMs>=3500)&&attemptTeleport('stuck',g,s,now))return;\n            if(now-st.progressAt>1100&&recoveryJump(g,s,now,'objective-no-route-progress'))st.progressAt=now;\n            if(now-st.progressAt>2300||(now>=st.controlGraceUntil&&st.mobility&&st.mobility.idleMs>4300&&now-st.mobility.lastRecoveryAt>1300)){\n                if(st.mobility)st.mobility.lastRecoveryAt=now;\n                if(st.navRetries<2){st.navRetries++;st.progressAt=now;st.bestRemaining=Infinity;\n                    const detour=typeof d.recoverNavigation==='function'&&d.recoverNavigation(g,s);\n                    if(!detour)st.bestRemaining=navigation.remaining;d.resetRoute();\n                    event('REPLAN',{id:g.id,retry:st.navRetries,ordinaryCollisionDetour:!!detour});}\n                else if(['drawer','door','generator'].indexOf(g.kind)>=0&&reapproach(s,now,'travel-blocked-by-furniture')){st.navRetries=0;st.bestRemaining=Infinity;}\n                else{abandon('stuck-without-safe-progress');return;}\n            }\n            if(now-st.goalSince>100000){abandon('goal-travel-timeout');return;}\n            if(now-st.lastProgressLog>2500){st.lastProgressLog=now;event('MOVEMENT_SAMPLE',{goal:g.id,x:p.x,z:p.z,remaining:navigation.remaining,waypoint:navigation.waypoint});}\n            mode('GO '+g.kind.toUpperCase(),g.id);\n        }catch(e){st.faulted=true;event('ERROR',{message:String(e&&e.stack||e).slice(0,1200)});stop('controller-error',false);}\n    }\n    function heartbeat(){if(st.active&&d.now()-st.lease>1200){event('WATCHDOG',{age:d.now()-st.lease});stop('host-heartbeat-lost',false);}}\n    function status(){\n        const s=st.lastSnapshot||{},t=s.threat||{};\n        return {active:st.active,mode:st.mode,reason:st.reason,run:st.run,round:s.round,stage:s.stage,phase:s.phase,\n            runContext:{round:st.round,stage:st.stage,mapVersion:st.mapVersion,character:st.character},\n            ready:!!(st.focused&&!st.sandbox&&!st.faulted&&s.available&&s.known&&t.available&&!s.out&&!s.down&&!s.caught&&!s.loading&&!s.unloading&&['hotel','backrooms','sanitarium'].indexOf(s.stage)>=0),\n            keys:{found:s.found,need:s.need},keyFilter:s.keyFilter||null,goal:st.goal?{id:st.goal.id,kind:st.goal.kind}:null,\n            survival:st.flee?{since:st.flee.at,awaitingGameLoss:!st.flee.lossAccepted,hideAgeMs:st.flee.hideSince?d.now()-st.flee.hideSince:0,hideBudgetMs:cfg.hideMaxMs,goal:st.flee.goal?{id:st.flee.goal.id,kind:st.flee.goal.kind}:null,suspended:st.flee.suspended?{id:st.flee.suspended.id,kind:st.flee.suspended.kind}:null,plans:st.flee.plans}:null,\n            threat:{available:!!t.available,pursued:!!t.pursued,ghosts:t.ghosts||[],positions:t.positions||[],leaving:t.leaving||0,lossSerial:t.lossSerial,lostConfirmed:!!t.lostConfirmed,lossProof:t.lossProof||null,lossAgeMs:t.lossAgeMs},\n            mobility:st.mobility?{idleMs:st.mobility.idleMs,maxStationaryMs:cfg.stationaryMaxMs,recoveries:st.mobility.recoveries,recoveryDeferredMs:Math.max(0,st.controlGraceUntil-d.now()),teleportTransitionDeferredMs:Math.max(0,st.teleportGraceUntil-d.now())}:null,\n            position:s.position?{x:s.position.x,y:s.position.y,z:s.position.z}:null,stats:st.stats,cleanupError:st.cleanupError||null,\n            guards:{focused:st.focused,sandbox:st.sandbox,available:!!s.available,known:!!s.known,out:!!s.out,down:!!s.down,caught:!!s.caught,\n                loading:!!s.loading,unloading:!!s.unloading,locked:!!s.locked,riding:!!s.riding,mapVersion:s.mapVersion,character:s.character,threatAvailable:!!t.available},\n            generatorOn:!!s.generatorOn,doorOpen:!!s.doorOpen,watchdogLease:st.lease,eventSequence:st.seq,events:st.events.slice(-20)};\n    }\n    return {tick:tick,stop:stop,heartbeat:heartbeat,status:status,state:st,dispose:function(){stop('disposed',false);st.disposed=true;}};\n}\n\n/* Pure opt-in continuous-run policy. No timers, movement, Unity, network or game-state writes. */\nfunction fridmanCreateAutoPolicy(options) {\n    'use strict';\n    const cfg=Object.assign({supported:false,enabled:true,stableMs:1800,retryGapMs:5000,maxStartsPerContext:4},options||{});\n    const st={supported:!!cfg.supported,enabled:!!(cfg.supported&&cfg.enabled),mode:'OFF',reason:'disabled',\n        context:null,readySince:null,nextAttempt:0,starts:0,blockedProgress:null,stopStamp:null,tripped:false,ignoreStopOnce:false};\n    function command(kind,now){\n        if(!st.supported)return;\n        st.enabled=kind==='start';st.ignoreStopOnce=st.enabled;st.tripped=false;st.readySince=null;st.blockedProgress=null;st.starts=0;st.stopStamp=null;\n        st.nextAttempt=Number(now)||0;st.mode=st.enabled?'WAIT':'OFF';st.reason=st.enabled?'enabled-by-start':'disabled-by-stop';\n    }\n    function trip(reason){st.enabled=false;st.tripped=true;st.mode='ERROR';st.reason=reason;st.readySince=null;}\n    function step(s,host,now){\n        if(!st.supported){st.mode='MANUAL';st.reason='automatic-mode-not-enabled-in-build';return null;}\n        if(!st.enabled){if(!st.tripped){st.mode='OFF';st.reason='disabled-by-stop';}return null;}\n        const g=s.guards||{},key=[s.round,s.stage,g.mapVersion,g.character].join('|');\n        const progress=[key,s.phase,s.keys&&s.keys.found,s.doorOpen,s.generatorOn,s.keyFilter&&s.keyFilter.authorized,s.keyFilter&&s.keyFilter.ready].join('|');\n        const rc=s.runContext,runHere=!rc||key===[rc.round,rc.stage,rc.mapVersion,rc.character].join('|');\n        if(st.context!==key){st.context=key;st.starts=0;st.blockedProgress=null;st.readySince=null;st.stopStamp=null;st.nextAttempt=now;}\n        if(s.active){st.ignoreStopOnce=false;st.mode='RUNNING';st.reason='enabled';st.readySince=null;return null;}\n        const stamp=[s.run,s.mode,s.reason].join('|');\n        if(st.ignoreStopOnce){st.stopStamp=stamp;st.ignoreStopOnce=false;}\n        if(s.run>0&&stamp!==st.stopStamp){\n            st.stopStamp=stamp;st.readySince=null;if(runHere)st.nextAttempt=Math.max(st.nextAttempt,now+cfg.retryGapMs);\n            if(s.reason==='controller-error'||s.reason==='native-host-error'||s.reason==='watchdog-error'||s.cleanupError||s.cleanupFailure){trip(s.reason||'owned-cleanup-error');return null;}\n            const transient=['app-not-focused','stage-loading-or-unloading','waiting-for-server-state','objective-components-unavailable',\n                'pursuit-hud-unavailable','player-downed-or-caught','player-left-active-round','round-changed','stage-or-scene-changed',\n                'local-character-replaced','host-heartbeat-lost','start-on-active-floor'];\n            // A bounded unsuccessful objective is not retried forever by restarting its attempt counters.\n            // Wait for a changed floor/objective state or an explicit START, while keeping the mode armed.\n            if(runHere&&transient.indexOf(s.reason)<0)st.blockedProgress=progress;\n        }\n        st.mode='WAIT';\n        if(st.blockedProgress===progress){st.reason=s.mode==='DONE'?'waiting-for-next-round':'waiting-for-objective-state-change';st.readySince=null;return null;}\n        if(st.blockedProgress!==null&&st.blockedProgress!==progress)st.blockedProgress=null;\n        if(s.cleanupPending||s.cleanupError||s.cleanupFailure){st.reason='owned-control-cleanup';st.readySince=null;return null;}\n        if(!host||!host.watchdogReady){st.reason='waiting-for-verified-host-watchdog';st.readySince=null;return null;}\n        if(!host.focused||host.sandbox){st.reason=host.sandbox?'local-monster-selected':'app-not-focused';st.readySince=null;return null;}\n        if(!s.ready||['search','boiler','chase'].indexOf(s.phase)<0||g.out||g.down||g.caught||g.loading||g.unloading||g.locked||g.riding||\n            (s.hiding&&s.hiding.busy)||s.drawerBusy){st.reason='waiting-for-safe-active-player';st.readySince=null;return null;}\n        if(st.starts>=cfg.maxStartsPerContext){st.reason='bounded-restart-budget-wait-next-floor';st.readySince=null;return null;}\n        if(st.readySince===null)st.readySince=now;\n        if(now-st.readySince<cfg.stableMs||now<st.nextAttempt){st.reason='waiting-for-stable-controls';return null;}\n        st.starts++;st.nextAttempt=now+cfg.retryGapMs;st.readySince=null;st.mode='STARTING';st.reason='safe-automatic-start';\n        return{start:true,source:'continuous-auto-mode',attempt:st.starts};\n    }\n    function status(){return{supported:st.supported,enabled:st.enabled,mode:st.mode,reason:st.reason,\n        automaticStartsThisContext:st.starts,maxAutomaticStartsPerContext:cfg.maxStartsPerContext,tripped:st.tripped};}\n    return{step:step,command:command,trip:trip,status:status,state:st};\n}\n\n/* TP KEY's original, permission-gated request, with a scoped reply sink instead of teleport.\n * No permission writes, fabricated key outcomes, raw net calls, or teleport calls.\n * Replies have no request ID. After the first possible send a single passive guard stays\n * on this menu (no timer), including after STOP/dispose. Only an explicit user AskWhere\n * may reach the original teleport branch; late/duplicate bot replies never do.\n */\nfunction fridmanCreateKeyTransport(menu) {\n    'use strict';\n    const key='__fridmanKeyReplyLeaseV1',owner='fridman-key-reply-v1';\n    const old=menu[key];\n    if(old){if(old.owner!==owner)throw new Error('Foreign key-reply lease');return old;}\n    if(typeof menu.OnEv!=='function'||typeof menu.AskWhere!=='function'||typeof menu.DevAct!=='function')throw new Error('TP KEY API unavailable');\n    const originalEv=menu.OnEv,originalAsk=menu.AskWhere,ownEv=Object.prototype.hasOwnProperty.call(menu,'OnEv'),ownAsk=Object.prototype.hasOwnProperty.call(menu,'AskWhere');\n    let pending=null,receiver=null,installed=false,everSent=false,manualWhat=null;\n    const audit={requests:0,responses:0,suppressedTeleports:0,manualOverrides:0,residualRepliesSuppressed:0,lastError:null};\n    function intact(){return !installed||(menu.OnEv===onEv&&menu.AskWhere===askWhere);}\n    function restore(){\n        if(!installed||pending||receiver||everSent)return;\n        if(menu.OnEv===onEv){if(ownEv)menu.OnEv=originalEv;else delete menu.OnEv;}\n        if(menu.AskWhere===askWhere){if(ownAsk)menu.AskWhere=originalAsk;else delete menu.AskWhere;}\n        installed=false;\n    }\n    function onEv(e){\n        if(e&&e.k==='dev_keys'){\n            if(manualWhat!==null){\n                const what=e.what==null||e.what==='key'?'':String(e.what);\n                if(what===manualWhat)manualWhat=null;\n                return originalEv.apply(this,arguments); // explicitly requested by the user, not the bot\n            }\n            if(pending){\n                const p=pending;pending=null;audit.responses++;audit.suppressedTeleports++;\n                if(receiver)receiver(e,p.context);\n            }else audit.residualRepliesSuppressed++;\n            return; // No request ID: unexpected/duplicate/late bot replies must never teleport.\n        }\n        return originalEv.apply(this,arguments);\n    }\n    function askWhere(){\n        // An explicit user TP request takes ownership. Its response remains the original menu's.\n        if(pending){pending=null;audit.manualOverrides++;if(receiver)receiver({error:'manual-tp-query-overrode-bot'},null);}\n        manualWhat=arguments[0]==null||arguments[0]==='key'?'':String(arguments[0]);\n        return originalAsk.apply(this,arguments);\n    }\n    function allowed(){return menu._evOn===true&&menu._allowed===true;}\n    const lease={owner:owner,\n        attach:function(fn){receiver=fn;},\n        allowed:allowed,\n        pending:function(){return !!pending;},\n        request:function(context){\n            if(!allowed()||pending||manualWhat!==null||Number(menu._keyAskT)>0||!intact())return false;\n            if(!installed){\n                // Never overwrite a third party's replacement with a stale captured handler.\n                if(menu.OnEv!==originalEv||menu.AskWhere!==originalAsk)return false;\n                menu.OnEv=onEv;menu.AskWhere=askWhere;installed=true;\n            }\n            pending={context:context};audit.requests++;\n            try{\n                // Mark possible send before the call, including synchronous replies and ambiguous throws.\n                everSent=true;const sent=menu.DevAct('dev_key_where','BOT KEY LOCATIONS','');\n                if(!sent&&pending&&pending.context===context){pending=null;if(audit.requests===1)everSent=false;}\n                return !!sent;\n            }catch(e){audit.lastError=String(e).slice(0,240);return false;} // keep an uncertain request quarantined\n        },\n        detach:function(){receiver=null;restore();},\n        status:function(){return{pending:!!pending,integrity:intact(),quarantined:!!(everSent&&!receiver),residualReplyGuard:!!(installed&&everSent),manualPending:manualWhat!==null,audit:Object.assign({},audit)};}\n    };\n    menu[key]=lease;return lease;\n}\n\nfunction fridmanCreateKeyLocator(d,options){\n    'use strict';\n    const cfg=Object.assign({timeoutMs:3000,retryMs:5000,maxRequests:2},options||{});\n    let context=null,ids=[],ready=false,reason='waiting-for-key-permission',attempts=0,nextRequest=0,askedAt=0,acceptedAt=0,disposed=false;\n    function reset(c){context=c;ids=[];ready=false;reason='waiting-for-key-locations';attempts=0;nextRequest=0;askedAt=0;acceptedAt=0;}\n    function receive(e,c){\n        if(disposed)return;\n        if(e.error){ids=[];ready=false;reason=e.error;nextRequest=d.now()+cfg.retryMs;return;}\n        if(c!==context||!d.allowed())return;\n        const what=e.what==null?'':String(e.what);\n        const valid=Array.isArray(e.ids)&&e.ids.length<=256&&['','key'].indexOf(what)>=0&&\n            e.ids.every(id=>typeof id==='string'&&id.length>0&&id.length<=96&&d.isDrawer(id));\n        if(!valid){ids=[];ready=false;reason='invalid-tp-key-response';return;}\n        ids=Array.from(new Set(e.ids));ready=true;acceptedAt=d.now();reason=ids.length?'server-key-locations-confirmed':'server-reports-no-key-drawers';\n    }\n    d.attach(receive);\n    function step(s){\n        const c=[s.round,s.stage,s.mapVersion,s.character].join('|');if(c!==context)reset(c);\n        if(disposed)return status();\n        if(!d.allowed()){ids=[];ready=false;reason='tp-key-permission-denied';return status();}\n        if(ready)return status();\n        if(d.pending()){\n            reason=askedAt&&d.now()-askedAt>cfg.timeoutMs?'tp-key-response-timeout-quarantined':'waiting-for-tp-key-response';return status();\n        }\n        if(!s.requestEnabled||s.phase!=='search'||s.found>=s.need||s.blocked){reason='waiting-for-safe-key-query';return status();}\n        if(attempts>=cfg.maxRequests){reason='tp-key-query-limit';return status();}\n        if(d.now()<nextRequest)return status();\n        attempts++;askedAt=d.now();nextRequest=d.now()+cfg.retryMs;reason='waiting-for-tp-key-response';\n        if(!d.request(context))reason='tp-key-query-not-sent';\n        return status();\n    }\n    function permits(id){return !disposed&&ready&&d.allowed()&&ids.indexOf(String(id))>=0;}\n    function status(){return{onlyKeys:true,authorized:!!(!disposed&&d.allowed()),ready:!!(!disposed&&ready&&d.allowed()),reason:reason,ids:ids.slice(),context:context,\n        source:ready?'original-permitted-dev_keys':null,requests:attempts,acceptedAt:acceptedAt||null};}\n    return{step:step,permits:permits,status:status,dispose:function(){disposed=true;ids=[];ready=false;d.detach();}};\n}\n\n/* Reversible local CHARACTER/obstacle collision pairs, EXIT movement only.\n * Floors (including a mixed floor/wall collider), triggers, and unknown geometry remain solid.\n * No global layer changes, collider disabling, gravity edits, transforms or collision-off switches.\n * Ground and a swept strip of real supporting surfaces must be verified before each short move.\n */\nfunction fridmanCreateExitCollisionLease(d,options){\n    'use strict';\n    const cfg=Object.assign({maxPairs:256},options||{}),pairs=new Map();\n    let character=null,context=null,active=false,reason='inactive',lastError=null;\n    const audit={enabledPairs:0,restoredPairs:0,preexistingIgnored:0,floorProtections:0,restores:0};\n    function restorePair(k,p){\n        if(!d.valid(p.character)||!d.valid(p.collider)){pairs.delete(k);return;}\n        if(d.ignored(p.character,p.collider)){\n            d.ignore(p.character,p.collider,false);\n            if(d.ignored(p.character,p.collider))throw new Error('Exit collision restore readback failed');\n            audit.restoredPairs++;\n        }\n        pairs.delete(k);\n    }\n    function release(why){\n        active=false;reason=why||'inactive';const errors=[];\n        for(const [k,p] of pairs){try{restorePair(k,p);}catch(e){errors.push(String(e));}}\n        audit.restores++;if(errors.length){lastError=errors.join('; ').slice(0,400);throw new Error(lastError);}\n        character=null;context=null;lastError=null;\n    }\n    function prepare(s){\n        if(!s.enabled){release('not-exit-movement');return false;}\n        if(!d.valid(s.character)||!s.grounded||!s.groundReady||!Array.isArray(s.supports)||!s.supports.length){release('floor-not-verified');return false;}\n        if(character&&(character!==d.id(s.character)||context!==s.context))release('exit-context-changed');\n        const supports=new Set(s.supports.map(d.id));\n        // Restore before continuing if a formerly non-floor mesh becomes a supporting surface.\n        for(const [k,p] of pairs)if(!d.valid(p.collider)||supports.has(d.id(p.collider))||d.floorLike(p.collider,s.position)||!d.near(p.collider,s.position,4))restorePair(k,p);\n        if(s.supports.some(c=>d.ignored(s.character,c))){release('floor-collision-already-ignored');return false;}\n        const obstacles=[];\n        for(const c of s.candidates||[]){\n            if(!d.valid(c)||d.id(c)===d.id(s.character)||d.trigger(c))continue;\n            if(supports.has(d.id(c))||d.floorLike(c,s.position)){audit.floorProtections++;continue;}\n            if(!d.knownObstacle(c,s.position))continue; // unclear/mixed geometry is NOT guessed away\n            obstacles.push(c);\n        }\n        if(obstacles.length>cfg.maxPairs||pairs.size+obstacles.filter(c=>!pairs.has(d.id(c))).length>cfg.maxPairs){release('exit-collision-budget');return false;}\n        character=d.id(s.character);context=s.context;active=true;reason='exit-obstacles-only';\n        try{\n            for(const c of obstacles){\n                const k=d.id(c);if(pairs.has(k))continue;\n                if(d.ignored(s.character,c)){audit.preexistingIgnored++;continue;}\n                // Journal BEFORE the setter so an exception cannot strand an owned ignore pair.\n                const p={character:s.character,collider:c};pairs.set(k,p);\n                d.ignore(s.character,c,true);\n                if(!d.ignored(s.character,c))throw new Error('Exit collision enable readback failed');\n                audit.enabledPairs++;\n            }\n        }catch(e){lastError=String(e).slice(0,300);try{release('exit-collision-error');}catch(_){}throw e;}\n        return true;\n    }\n    return{prepare:prepare,release:release,\n        canPass:function(c){return !!(active&&character!==null&&d.valid(c)&&!d.trigger(c)&&d.ignoredCharacter(character,c));},\n        status:function(){return{requested:true,active:active,reason:reason,ownedPairs:pairs.size,cleanupPending:pairs.size>0,lastError:lastError,audit:Object.assign({},audit)};}};\n}\n\n/* Pure, bot-owned navigation. Reads only current walk graph and rendered, locally-targeting pursuers. */\nfunction fridmanPlanEscape(r,M,R,position,context) {\n    'use strict';\n    const ctx=context||{},n=M.cols*M.rows,from=R.CellAt(position.x,position.z);\n    if(from<0||!r.Walkable(from))return null;\n    const threats=(ctx.positions||[]).filter(p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.z)).slice(0,6);\n    const points=Array(n),clearance=Array(n).fill(80),seen=Array(n).fill(false),degree=Array(n).fill(0);\n    function bfs(seed){const d=Array(n).fill(-1),q=[];if(r.Walkable(seed)){d[seed]=0;q.push(seed);}\n        for(let k=0;k<q.length;k++)for(const j of r._adj[q[k]])if(d[j]<0&&r.Walkable(j)){d[j]=d[q[k]]+1;q.push(j);}return d;}\n    const ghostDistances=threats.map(p=>bfs(R.CellAt(p.x,p.z)));\n    for(let i=0;i<n;i++)if(r.Walkable(i)){\n        const p=points[i]={x:R.LaneX(i),z:R.LaneZ(i)};degree[i]=r._adj[i].filter(j=>r.Walkable(j)).length;\n        for(let k=0;k<threats.length;k++){\n            const t=threats[k],direct=Math.hypot(p.x-t.x,p.z-t.z),gd=ghostDistances[k][i];\n            const visible=r.Sees(t.x,t.z,p.x,p.z,0);seen[i]=seen[i]||visible;\n            const distance=gd>=0?Math.max(direct,Math.max(0,gd*M.cell-M.cell*0.5)):(visible?direct:80);\n            clearance[i]=Math.min(clearance[i],distance);\n        }\n    }\n    // A 5x5 room has many grid neighbours but can still have ONE real way out. Prune leaf room regions,\n    // retaining corridor regions and rooms with two distinct open gates (including parallel gates to a corridor).\n    const region=Array(n).fill(-1),regions=[];\n    for(let seed=0;seed<n;seed++)if(r.Walkable(seed)&&region[seed]<0){\n        const id=regions.length,q=[seed],kind=r._kind[seed];region[seed]=id;regions.push({kind:kind,edges:[],alive:true});\n        for(let k=0;k<q.length;k++)for(const j of r._adj[q[k]])if(r.Walkable(j)&&region[j]<0&&r._kind[j]===kind){region[j]=id;q.push(j);}\n    }\n    for(let i=0;i<n;i++)if(region[i]>=0)for(const j of r._adj[i])if(i<j&&region[j]>=0&&region[i]!==region[j]){\n        regions[region[i]].edges.push(region[j]);regions[region[j]].edges.push(region[i]);\n    }\n    const degrees=regions.map(x=>x.edges.length),prune=[];\n    for(let i=0;i<regions.length;i++)if(regions[i].kind!=='.'&&degrees[i]<=1)prune.push(i);\n    for(let k=0;k<prune.length;k++){\n        const i=prune[k];if(!regions[i].alive)continue;regions[i].alive=false;\n        for(const j of regions[i].edges)if(regions[j].alive){degrees[j]--;if(regions[j].kind!=='.'&&degrees[j]<=1)prune.push(j);}\n    }\n    const shelters={};\n    for(const h of ctx.shelters||[]){const cell=R.CellAt(h.point.x,h.point.z);if(cell>=0&&r.Walkable(cell))(shelters[cell]||(shelters[cell]=[])).push(h);}\n    const cost=Array(n).fill(Infinity),steps=Array(n).fill(0),parent=Array(n).fill(-1),done=Array(n).fill(false);\n    cost[from]=0;\n    // At most 480 cells on these floors; no Unity calls, writes to the game graph, or hidden ghost roster.\n    for(let k=0;k<n;k++){\n        let i=-1,best=Infinity;for(let j=0;j<n;j++)if(!done[j]&&cost[j]<best){best=cost[j];i=j;}\n        if(i<0)break;done[i]=true;if(steps[i]>=13)continue;\n        for(const j of r._adj[i]){\n            if(!r.Walkable(j)||done[j]||(i===from&&(ctx.avoidFirst===j||(ctx.avoidFirsts||[]).indexOf(j)>=0)))continue;\n            if(threats.length&&clearance[j]<Math.min(2.2,clearance[from]-0.6))continue;\n            const hazard=Math.max(0,8-clearance[j])*2+(seen[j]&&clearance[j]<12?2.5:0);\n            const c=cost[i]+M.cell+hazard;\n            if(c<cost[j]){cost[j]=c;steps[j]=steps[i]+1;parent[j]=i;}\n        }\n    }\n    const startDirect=threats.length?Math.min(...threats.map(t=>Math.hypot(position.x-t.x,position.z-t.z))):80;\n    let chosen=null;\n    for(let i=0;i<n;i++){\n        if(!Number.isFinite(cost[i])||(!shelters[i]&&steps[i]<2)||steps[i]>12||degree[i]<1)continue;\n        const cells=[];let cur=i;while(cur>=0&&cells.length<=n){cells.push(cur);if(cur===from)break;cur=parent[cur];}\n        if(cells[cells.length-1]!==from)continue;cells.reverse();\n        let firstOff=-1,bends=0,risk=0;\n        for(let k=1;k<cells.length;k++){\n            if(!seen[cells[k]]&&firstOff<0)firstOff=k;\n            risk=Math.max(risk,Math.max(0,5-clearance[cells[k]])*(k<=3?1.5:1));\n            if(k>=2&&cells[k]-cells[k-1]!==cells[k-1]-cells[k-2])bends++;\n        }\n        const a=points[cells[1]===undefined?cells[0]:cells[1]],dx=a.x-position.x,dz=a.z-position.z,direction=ctx.direction;\n        const dn=Math.hypot(dx,dz),vn=direction?Math.hypot(direction.x,direction.z):0;\n        const reverse=vn>0&&dn>0?Math.max(0,-(dx*direction.x+dz*direction.z)/(dn*vn))*8:0;\n        let recentPenalty=0;for(const c of ctx.recent||[]){\n            if(c===i)recentPenalty+=32;\n            else if(c>=0&&Math.abs(R.Col(c)-R.Col(i))+Math.abs(R.Row(c)-R.Row(i))<=2)recentPenalty+=4;\n        }\n        const corridor=typeof R.Corridor==='function'&&R.Corridor(i)!=='';\n        const off=threats.length&&!seen[i],early=off&&firstOff>0?12/(1+firstOff*0.5):0;\n        let earlyDirect=startDirect;\n        for(const c of cells.slice(1,4))for(const t of threats)earlyDirect=Math.min(earlyDirect,Math.hypot(points[c].x-t.x,points[c].z-t.z));\n        const endDirect=threats.length?Math.min(...threats.map(t=>Math.hypot(points[i].x-t.x,points[i].z-t.z))):80;\n        // Grid sight can be conservative at the edge of a connecting doorway. Never buy that apparent cover\n        // by running several metres TOWARDS a close pursuer (actual failed hotel run 53, log 7550).\n        const approachPenalty=Math.max(0,startDirect-earlyDirect)*8+Math.max(0,startDirect-endDirect)*4;\n        const trapped=!regions[region[i]].alive;\n        const base=Math.min(32,clearance[i])*0.85+(off?16:0)+early+Math.min(4,degree[i])*1.2+\n            Math.min(4,bends)*(threats.length?1.4:4)+(corridor?3:0)-steps[i]*0.45-risk*2-reverse-recentPenalty-approachPenalty-(degree[i]===1?16:0);\n        const score=base-(trapped?36:0);\n        if(steps[i]>=2&&(!chosen||score>chosen.score))chosen={cell:i,cells:cells,score:score,occluded:!!off,clearance:clearance[i],firstCell:cells[1],trapped:trapped};\n        // A dead-end is useful ONLY as an actual offered hiding spot, reached off the pursuer's sight with time to enter.\n        const margin=clearance[i]/4.2-steps[i]*M.cell/4;\n        const emergency=trapped&&!regions[region[from]].alive&&region[i]===region[from]&&endDirect>5.5;\n        if(threats.length&&(off||emergency)&&clearance[i]>4&&margin>0.7)for(const h of shelters[i]||[]){\n            const p=points[i];if(!r.Sees(p.x,p.z,h.point.x,h.point.z,0.1))continue;\n            const exposed=threats.some(t=>r.Sees(t.x,t.z,h.point.x,h.point.z,0));if(exposed&&!emergency)continue;\n            // Last ordinary option inside an already trapped room: try a real offered spot, never claim it unseen.\n            // The server decides whether it saw the entry; only the original later LostText can confirm success.\n            const hs=base+(off?30:38)+Math.min(5,margin)*1.5;\n            if(!chosen||hs>chosen.score)chosen={cell:i,cells:cells,score:hs,occluded:!exposed,clearance:clearance[i],firstCell:cells[1],shelter:h,trapped:trapped,emergencyShelter:exposed&&emergency};\n        }\n    }\n    if(!chosen)return null;\n    // Exact door/connecting-doorway crossings, as the captured FloorRoute.From; all points stay fixed during fleeing.\n    const out=[],put=(x,z)=>{const last=out[out.length-1];if(!last||Math.hypot(last.x-x,last.z-z)>0.03)out.push({x:x,z:z,fixed:true});};\n    const mid=c=>put(R.LaneX(c),R.LaneZ(c));\n    const cells=chosen.cells;\n    if(!r._connAt[cells[0]])mid(cells[0]);else put(R.X(cells[0]),R.Z(cells[0]));\n    for(let k=0;k+1<cells.length;k++){\n        const a=cells[k],b=cells[k+1],key=a<b?a*n+b:b*n+a,d=r._doorAt[key];\n        if(d){const sign=d.front===a?1:-1;put(d.x-d.dx*0.6*sign,d.z-d.dz*0.6*sign);put(d.x+d.dx*0.6*sign,d.z+d.dz*0.6*sign);}\n        const conn=r._connAt[b];\n        if(conn){const ux=R.Col(b)-R.Col(a),uz=-(R.Row(b)-R.Row(a));\n            put(conn.x-ux*1.85,conn.z-uz*1.85);put(conn.x,conn.z);put(conn.x+ux*1.85,conn.z+uz*1.85);}\n        else mid(b);\n    }\n    // Replanning must not first pull the player backwards to their current cell's middle.\n    if(out.length>1&&r.Sees(position.x,position.z,out[1].x,out[1].z,0.20))out.shift();\n    if(chosen.shelter)put(chosen.shelter.point.x,chosen.shelter.point.z);\n    chosen.points=out;chosen.threats=threats;return chosen;\n}\n\n/* Passive, owned NoticeFlash lifecycle observation. Calls every original unchanged; never manufactures Lost or changes a chaser. */\nfunction fridmanObserveThreatLifecycle(notice,deps) {\n    'use strict';\n    const d=deps||{},owner='fridman-notice-observer-v1',slot='__fridmanNoticeObserverV1';\n    if(!notice)throw new Error('NoticeFlash missing');\n    const old=notice[slot];\n    if(old&&old.owner!==owner)throw new Error('Foreign NoticeFlash observer');\n    if(old&&typeof old.dispose==='function'&&old.dispose()===false)throw new Error('Previous NoticeFlash observer still owns methods');\n    let disposed=false,context=null,previous=null,sequence=0,last=null;\n    const hooks=[],audit={updates:0,events:0,lostCalls:0,acceptedLost:0,unseenDismissals:0,retargets:0,readbacks:0,errors:0};\n    const clock=()=>Number(d.now?d.now():Date.now());\n    function capture(){\n        return {context:String(d.context()),active:d.active()===true,serial:sequence,\n            chasers:Array.isArray(notice._chasers)?notice._chasers.slice():[],\n            leaving:Array.isArray(notice._leaving)?notice._leaving.length:0,\n            lostOn:notice._lostOn===true,lostT:Number(notice._lostT)||0,lure:notice._lureOn===true};\n    }\n    function quiet(s){return s.active&&s.chasers.length===0&&s.leaving===0;}\n    function intact(){return !disposed&&hooks.every(h=>notice[h.name]===h.wrapper);}\n    function proof(kind,before,after){\n        if(!intact()||!before.active||!quiet(after)||before.context!==after.context||after.serial!==before.serial)return false;\n        context=after.context;last={serial:++sequence,at:clock(),context:context,proof:kind};return true;\n    }\n    function unseenRemoved(before,after){\n        if(!before.chasers.length||!quiet(after)||before.context!==after.context||!before.active)return false;\n        // References belong to the original HUD. Its Update increments t/seen before splicing them out.\n        // This is NOT \"the flag was quiet for two seconds\": every actual removed record must match the\n        // captured original never-seen dismissal branch. A seen chase/grab/reset cannot pass this test.\n        for(const c of before.chasers){\n            if(!c||c.seen!==false||!Number.isFinite(Number(c.t))||Number(c.t)<2.0)return false;\n            const state=typeof d.stateOf==='function'?Number(d.stateOf(c.ghost)):NaN;\n            if(!Number.isFinite(state)||state===2||state===6)return false;\n            if(Number(c.laugh)>0&&(state===2||state===3))return false;\n        }\n        return true;\n    }\n    function afterCall(kind,before,args){\n        const after=capture();\n        if(kind==='Lost'){\n            audit.lostCalls++;\n            if(after.lostOn&&after.lostT===0&&proof('NoticeFlash.Lost',before,after))audit.acceptedLost++;\n        }else if(kind==='Update'){\n            audit.updates++;\n            if(unseenRemoved(before,after)&&proof('NoticeFlash.Update-dismissed-unseen-notice',before,after))audit.unseenDismissals++;\n        }else if(kind==='OnEv'){\n            audit.events++;\n            const e=args[0];\n            if(e&&e.k==='noticed'&&e.sid!==d.mySid()&&before.chasers.some(c=>Number(c.ghost)===Number(e.ghost))&&\n                proof('NoticeFlash.OnEv-retargeted-away',before,after))audit.retargets++;\n        }\n        previous=after;\n    }\n    function attach(name){\n        const original=notice[name];if(typeof original!=='function')return;\n        const had=Object.prototype.hasOwnProperty.call(notice,name);\n        const wrapper=function(){\n            let before=null;try{before=capture();}catch(_){audit.errors++;}\n            // Original exceptions/return values/receiver/arguments retain their exact behavior.\n            const result=original.apply(this,arguments);\n            if(before&&!disposed)try{afterCall(name,before,arguments);}catch(_){audit.errors++;}\n            return result;\n        };\n        notice[name]=wrapper;\n        if(notice[name]!==wrapper)throw new Error('Cannot observe original NoticeFlash.'+name);\n        hooks.push({name:name,original:original,wrapper:wrapper,had:had});\n    }\n    function dispose(){\n        if(disposed)return true;\n        for(const h of hooks)if(notice[h.name]===h.wrapper){if(h.had)notice[h.name]=h.original;else delete notice[h.name];}\n        disposed=true;previous=null;\n        if(notice[slot]===api)delete notice[slot];return hooks.every(h=>notice[h.name]!==h.wrapper);\n    }\n    function poll(){\n        if(disposed)return status();\n        try{\n            const s=capture();audit.readbacks++;\n            if(context!==s.context){context=s.context;previous=null;last=null;}\n            // Some SDK hosts cache Update at registration; observe the SAME original mutated records between\n            // snapshots as a read-only fallback. Context/active gates exclude floor, ride and caught cleanup.\n            if(previous&&unseenRemoved(previous,s)&&proof('NoticeFlash.removed-unseen-notice',previous,s))audit.unseenDismissals++;\n            previous=capture();\n        }catch(_){audit.errors++;}\n        return status();\n    }\n    function status(){return {owner:owner,supported:hooks.some(h=>h.name==='Lost'),integrity:intact(),disposed:disposed,serial:sequence,\n        last:last?Object.assign({},last):null,audit:Object.assign({},audit)};}\n    const api={owner:owner,poll:poll,status:status,dispose:dispose};\n    try{for(const name of ['Lost','Update','OnEv'])attach(name);notice[slot]=api;previous=capture();context=previous.context;}\n    catch(e){dispose();throw e;}\n    return api;\n}\n\n/* Pure bounded forward-route hazard skipping. No Unity/network/state setters. */\nfunction fridmanPlanExitObstacleHop(q) {\n    'use strict';\n    const no=reason=>({needed:false,reason:reason,candidates:[]});\n    const finite=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.z),flat=(a,b)=>Math.hypot(a.x-b.x,a.z-b.z);\n    if(!q||q.enabled!==true)return no('obstacle-hop-not-enabled');\n    if(q.current!==true||q.phase!=='chase'||q.generatorOn!==true||!q.goal||q.goal.kind!=='exit'||!finite(q.goal.point)||!finite(q.position))return no('not-current-original-finale-exit');\n    if(!Array.isArray(q.path)||q.path.length<1||q.path.length>192||q.path.some(p=>!finite(p)))return no('invalid-forward-exit-route');\n    if(!Array.isArray(q.hazards)||q.hazards.length>768)return no('hazard-budget-or-source-unavailable');\n    const hazards=q.hazards;\n    for(const h of hazards){\n        if(!h||typeof h.id!=='string'||typeof h.kind!=='string')return no('invalid-hazard');\n        if(h.shape==='rect'){\n            if(![h.x0,h.z0,h.x1,h.z1].every(Number.isFinite)||h.x0>h.x1||h.z0>h.z1)return no('invalid-hazard-rectangle');\n        }else if(h.shape==='circle'){\n            if(!finite(h)||!Number.isFinite(h.radius)||h.radius<=0||h.radius>8)return no('invalid-hazard-circle');\n        }else return no('unknown-hazard-shape');\n    }\n    if(!Number.isFinite(q.radius)||q.radius<=0||q.radius>1)return no('invalid-avatar-radius');\n    const bodyRadius=Math.max(0.32,q.radius+0.04),pad=bodyRadius+0.30;\n    const lane=q.lane;\n    if(lane&&(!Array.isArray(lane.points)||lane.points.length<2||lane.points.length>192||lane.points.some(p=>!finite(p))||!Number.isFinite(lane.half)||lane.half<=0||lane.half>8))return no('invalid-original-smoke-lane');\n    function onLane(p){\n        if(!lane)return true;let best=Infinity;\n        for(let i=1;i<lane.points.length;i++){const a=lane.points[i-1],b=lane.points[i],dx=b.x-a.x,dz=b.z-a.z,ll=dx*dx+dz*dz,t=ll?Math.max(0,Math.min(1,((p.x-a.x)*dx+(p.z-a.z)*dz)/ll)):0;best=Math.min(best,Math.hypot(p.x-a.x-dx*t,p.z-a.z-dz*t));}\n        return best+bodyRadius+0.04<=lane.half;\n    }\n    const points=[{x:q.position.x,z:q.position.z}],lengths=[0];let total=0;\n    for(const p of q.path){const previous=points[points.length-1],n=flat(previous,p);if(n<0.025)continue;total+=n;points.push({x:p.x,z:p.z});lengths.push(total);}\n    if(points.length<2||total>600||flat(points[points.length-1],q.goal.point)>0.2)return no('route-does-not-end-at-real-exit');\n    // Keep a short final normal walk. A local hop is never an own/server escape confirmation.\n    const maximum=Math.min(14,total-1.25);\n    if(maximum<2.5)return no('already-near-exit');\n    function at(s){\n        s=Math.max(0,Math.min(total,s));\n        for(let i=1;i<points.length;i++)if(lengths[i]>=s){const a=points[i-1],b=points[i],n=lengths[i]-lengths[i-1],t=n>0?(s-lengths[i-1])/n:0;return{x:a.x+(b.x-a.x)*t,z:a.z+(b.z-a.z)*t};}\n        return points[points.length-1];\n    }\n    function inside(h,p){\n        if(h.shape==='circle')return Math.hypot(p.x-h.x,p.z-h.z)<=h.radius+pad;\n        return p.x>=h.x0-pad&&p.x<=h.x1+pad&&p.z>=h.z0-pad&&p.z<=h.z1+pad;\n    }\n    const touched=new Map();let first=Infinity;\n    // Expanded zones are at least 1.2m thick; 0.2m route samples cannot jump over a narrow trap.\n    for(let s=0;s<=Math.min(total,maximum+1.0)+0.01;s+=0.2){const p=at(s);for(const h of hazards)if(inside(h,p)){if(!touched.has(h.id))touched.set(h.id,{id:h.id,kind:h.kind,firstMetres:s});first=Math.min(first,s);}}\n    const knownAhead=first<=6.0,slowed=q.slowed===true&&Number.isFinite(q.slowProgressMs)&&q.slowProgressMs>=900;\n    if(!knownAhead&&!slowed)return no('no-near-route-hazard-or-confirmed-slow-progress');\n    const candidates=[];\n    // Prefer a bounded longer skip over a cluster of traps, not a separate teleport for each piece.\n    for(let s=maximum;s>=2.5&&candidates.length<12;s-=0.4){\n        if(knownAhead&&s<first+1.0)continue;\n        const p=at(s),ahead=at(Math.min(total,s+0.9));\n        if(flat(p,q.position)<1.8||!onLane(p)||!onLane(ahead)||hazards.some(h=>inside(h,p)||inside(h,ahead)))continue;\n        const next=at(Math.min(total,s+0.6));\n        candidates.push({point:{x:p.x,y:q.position.y,z:p.z},aim:{x:next.x,z:next.z},advanceMetres:s,remainingMetres:total-s,\n            geometrySkipped:Array.from(touched.values()).filter(h=>h.firstMetres<s).slice(0,48)});\n    }\n    return{needed:true,reason:knownAhead?'known-exit-hazard-ahead':'confirmed-slow-exit-progress',firstHazardMetres:Number.isFinite(first)?first:null,\n        totalRemainingMetres:total,maxHopMetres:14,zonePaddingMetres:pad,hazardCount:hazards.length,candidates:candidates};\n}\n\n/* Existing SDK JsEnv: SDK movement/original callbacks; permitted TP KEY data and owned EXIT collision pairs. */\nfunction fridmanCreateGameBot(mailboxName, config) {\n    'use strict';\n    const U=require('UnityEngine'),UI=require('UnityEngine.UI'),ES=require('UnityEngine.EventSystems');\n    const Z=require('ZEPETO.Character.Controller');\n    function mod(path){return require('Assets/Project/Scripts/'+path+'.ts');}\n    function component(path){return U.Object.FindObjectOfType($typeof(mod(path).default));}\n    const Anchor=mod('Player/HuntAnchors'),BoilerModule=mod('Player/BoilerVerbs');\n    const M=mod('Core/MapData').default,R=mod('Hunt/FloorRoute').default,Grid=mod('Core/MapGrid').default;\n    const Lock=mod('Player/InputLock').default,Scenes=mod('Hunt/StageScenes').default;\n    const I=component('Player/HuntInteract'),F=component('Player/HuntRunFlow'),B=component('Player/BoilerVerbs');\n    const G=component('Player/FloorPathGuide'),D=component('Player/Downed'),N=component('Hunt/NoticeFlash');\n    let ghostClient=component('Hunt/GhostClient'),nextGhostLookup=0;\n    const mailboxGO=U.GameObject.Find(mailboxName),mailbox=mailboxGO?mailboxGO.GetComponent($typeof(UI.Text)):null;\n    if(!I||!F||!B||!G||!D||!N||!mailbox)throw new Error('Objective bot components/mailbox missing');\n    if(typeof setInterval!=='function'||typeof clearInterval!=='function')throw new Error('SDK watchdog unavailable; bot not enabled');\n    let character=null,ownedMovement=false,movedCharacter=null,ownedHold=null,ownedHide=null,routeCache=null,pathCache=null,movementAudit=null,navInfo=null;\n    let lastCommand=0,nextMail=0,lastMailSequence=-1,watchdogTicks=0,disposed=false,disposeRequested=false,cleanupRetries=0,cleanupFailure=null;\n    const movementInput={ticks:0,sdkCalls:0,stops:0,stickMagnitude:0,lastFrame:null,lastCall:0,lastStop:0};\n    const holdAudit={downs:0,ups:0,lastDownAt:0,lastUpAt:0,lastDuration:0,longestDuration:0};\n    const jumpAudit={requests:0,airborneObserved:0,landingsObserved:0,last:null};let nextJumpProbe=0,lastJumpAt=-10000;\n    const preferenceKey='__fridmanObjectiveBotAutoPreferenceV1',preferenceOwner='fridman-objective-auto-v1';\n    const automaticSupported=!!(config&&config.autoMode),remembered=automaticSupported?globalThis[preferenceKey]:null;\n    if(remembered&&remembered.owner!==preferenceOwner)throw new Error('Foreign automatic-bot preference; refusing overwrite');\n    const automatic=fridmanCreateAutoPolicy({supported:automaticSupported,enabled:!remembered||remembered.enabled!==false});\n    function rememberAutomatic(){\n        if(!automaticSupported)return;const a=automatic.status(),old=globalThis[preferenceKey];\n        // Only our own in-memory preference survives compatible reinjection. No game saves, packets or account fields.\n        if(!old||old.enabled!==a.enabled||old.tripped!==a.tripped)globalThis[preferenceKey]={owner:preferenceOwner,enabled:a.enabled,tripped:a.tripped};\n    }\n    rememberAutomatic();\n    const keyOnly=!!(config&&config.keyOnly),exitPassRequested=!!(config&&config.exitPass);\n    // Explicit latest user opt-in. Independent of TP KEY data/permission and disabled in unrequested builds.\n    const teleportRequested=!!(config&&config.teleportRescue===true);\n    const obstacleRequested=teleportRequested&&!!(config&&config.exitObstacleTeleport===true);\n    const finishRequested=obstacleRequested&&!!(config&&config.exitFinishTeleport===true);\n    const finishBudget={context:null,probes:0,requested:false};let nextFinishProbe=0;\n    const slowReader=obstacleRequested?mod('Player/PlayerSlow').default:null,vineReader=obstacleRequested?mod('Hunt/VineWalls').default:null;\n    let obstacleDirector=obstacleRequested?component('Hunt/ChaseDirector'):null,nextObstacleLookup=0,obstacleProposal=null,obstacleProgress=null,obstacleSlowProof=null;\n    const obstacleAudit={checks:0,detections:0,last:null};\n    const teleportAPI=teleportRequested&&!!(U.Quaternion&&typeof U.Quaternion.Euler==='function'&&\n        ['RaycastAll','OverlapCapsule'].every(k=>typeof U.Physics[k]==='function'));\n    const teleportAudit={requests:0,confirmed:0,failed:0,refused:0,groundProbes:0,capsuleProbes:0,last:null,lastRefusal:null};\n    let nextTeleportProbe=0,lastTeleportAt=-10000;\n    let keyMenu=null,keyTransport=null,keyLocator=null,nextKeyLookup=0,keyRequestEnabled=false,lastExitProbe=null;\n    const collisionAPI=exitPassRequested&&['IgnoreCollision','GetIgnoreCollision','RaycastAll','OverlapSphere'].every(k=>typeof U.Physics[k]==='function');\n    function boundsOf(c){\n        const b=c.bounds;if(!b||!b.min||!b.max)return null;\n        const a=b.min,z=b.max;return [a.x,a.y,a.z,z.x,z.y,z.z].every(Number.isFinite)?{min:a,max:z}:null;\n    }\n    const exitCollision=collisionAPI?fridmanCreateExitCollisionLease({\n        valid:valid,id:c=>Number(c.GetInstanceID()),trigger:c=>c.isTrigger===true,\n        ignored:(a,b)=>U.Physics.GetIgnoreCollision(a,b)===true,\n        ignore:(a,b,v)=>U.Physics.IgnoreCollision(a,b,v),\n        ignoredCharacter:(id,c)=>valid(character)&&valid(character.characterController)&&Number(character.characterController.GetInstanceID())===id&&U.Physics.GetIgnoreCollision(character.characterController,c)===true,\n        floorLike:(c,p)=>{const b=boundsOf(c);return !b||b.max.y<=p.y+0.26;},\n        knownObstacle:(c,p)=>{const b=boundsOf(c);return !!(b&&b.max.y>p.y+0.26&&b.min.y<p.y+2.6);},\n        near:(c,p,m)=>{const b=boundsOf(c);if(!b)return true;return p.x>=b.min.x-m&&p.x<=b.max.x+m&&p.z>=b.min.z-m&&p.z<=b.max.z+m;}\n    }):null;\n    function keyContext(s){return[s.round,s.stage,s.mapVersion,s.character].join('|');}\n    function readKeyLocations(s){\n        if(!keyOnly)return{onlyKeys:false,ready:true,reason:'ordinary-drawer-search'};\n        if(keyMenu&&!scriptAlive(keyMenu)){if(keyLocator)keyLocator.dispose();keyMenu=null;keyTransport=null;keyLocator=null;}\n        if(!keyMenu&&now()>=nextKeyLookup){\n            nextKeyLookup=now()+1000;keyMenu=component('Dev/CheatMenu');\n            if(scriptAlive(keyMenu)){\n                keyTransport=fridmanCreateKeyTransport(keyMenu);\n                keyLocator=fridmanCreateKeyLocator({now:now,allowed:()=>scriptAlive(keyMenu)&&keyTransport.allowed(),\n                    attach:f=>keyTransport.attach(f),detach:()=>keyTransport.detach(),pending:()=>keyTransport.pending(),request:c=>keyTransport.request(c),\n                    isDrawer:id=>Anchor.default.All().some(a=>a&&a.kind===Anchor.ANCHOR_DRAWER&&String(a.id)===id)});\n            }else keyMenu=null;\n        }\n        if(!keyLocator)return{onlyKeys:true,ready:false,reason:'tp-key-component-unavailable',ids:[]};\n        return keyLocator.step({round:s.round,stage:s.stage,mapVersion:s.mapVersion,character:s.character,phase:s.phase,found:s.found,need:s.need,\n            requestEnabled:keyRequestEnabled&&s.round===controller.state.round&&s.stage===controller.state.stage&&s.mapVersion===controller.state.mapVersion&&s.character===controller.state.character,blocked:s.locked||s.riding||s.out||s.down||s.caught||s.loading||s.unloading||s.drawerBusy||s.hideBusy||s.threat.pursued||s.threat.leaving>0});\n    }\n    function keyPermits(id,s){\n        return !keyOnly||!!(keyLocator&&s.keyFilter&&s.keyFilter.ready&&s.keyFilter.context===keyContext(s)&&\n            Number(F.Round())===s.round&&String(M.stage)===s.stage&&Number(Scenes.Version)===s.mapVersion&&\n            valid(character)&&Number(character.GetInstanceID())===s.character&&keyLocator.permits(id));\n    }\n    let lossSerial=0,lastLost=false,lastLostTime=0,lossContext=null,lossEvidence=null,observedLoss=0,threatObserver=null,escapeSequence=0,lastEscapeFirst=null;\n    let ownedHideAt=0,ownedDrawer=null,jumpDrive=null;\n    const interactionAudit={checks:0,accepted:0,facingPulses:0,reapproaches:0,cancelledDrawers:0,rejected:{},last:null};\n    const recoveryAudit={requests:0,detours:0,noSafeDetours:0,last:null};\n    const hideEntryAudit={checks:0,accepted:0,rejected:0,last:null};\n    const now=()=>Date.now(),vec=(x,y,z)=>new U.Vector3(x,y,z);\n    function valid(o){return !!o&&U.Object.op_Inequality(o,null);}\n    function scriptAlive(o){return !!(o&&valid(o.gameObject));}\n    function currentCharacter(){const ps=Z.ZepetoPlayers.instance,lp=ps?ps.LocalPlayer:null;return lp&&lp.zepetoPlayer?lp.zepetoPlayer.character:null;}\n    function point(t){const p=t.position;return{x:Number(p.x),y:Number(p.y),z:Number(p.z)};}\n    function flat(a,b){return Math.hypot(a.x-b.x,a.z-b.z);}\n    function anchorPosition(a){return a&&valid(a.t)?point(a.t):null;}\n    function stopMove(){\n        try{if(ownedMovement){if(valid(movedCharacter)){movedCharacter.StopMoving();movementInput.stops++;movementInput.lastStop=now();}ownedMovement=false;movedCharacter=null;movementInput.stickMagnitude=0;}}\n        finally{jumpDrive=null;lastExitProbe=null;if(exitCollision)exitCollision.release('movement-stopped');}\n    }\n    function move(dx,dz,magnitude){\n        const n=Math.hypot(dx,dz);if(n<1e-5){stopMove();return;}\n        if(!valid(character)||typeof character.Move!=='function'||typeof character.StopMoving!=='function')throw new Error('Local movement API unavailable');\n        const ux=dx/n,uz=dz/n;\n        if((magnitude||1)>=0.6&&(!movementAudit||(movementAudit.pending&&movementAudit.dx*ux+movementAudit.dz*uz<0.75))){\n            movementAudit={pending:true,at:now(),from:point(character.transform),dx:ux,dz:uz};\n        }\n        // No transform/velocity/speed edits. Only explicitly requested, owned EXIT collision pairs may differ.\n        ownedMovement=true;movedCharacter=character;cleanupRetries=0;\n        character.Move(vec(ux*(magnitude||1),0,uz*(magnitude||1)));\n        movementInput.sdkCalls++;movementInput.stickMagnitude=magnitude||1;movementInput.lastCall=now();\n    }\n    function releaseHold(){\n        const h=ownedHold;if(!h)return;\n        if(valid(h.trigger))h.trigger.OnPointerUp(h.pointer);\n        else if(B&&B.Holding())B.HoldUp(); // normal release, only while this bot owns the press\n        if(B.Holding())throw new Error('Original pointer-up did not release generator hold');\n        holdAudit.ups++;holdAudit.lastUpAt=now();holdAudit.lastDuration=now()-h.at;\n        holdAudit.longestDuration=Math.max(holdAudit.longestDuration,holdAudit.lastDuration);ownedHold=null;\n    }\n    function auditMovement(p){\n        const a=movementAudit;if(!a||!a.pending||!p||!ownedMovement||now()-a.at<250)return;\n        const dx=p.x-a.from.x,dz=p.z-a.from.z,len=Math.hypot(dx,dz);if(len<0.12)return;\n        a.pending=false;a.metres=len;a.cosine=(dx*a.dx+dz*a.dz)/len;a.milliseconds=now()-a.at;\n        if(len<=1.5&&a.cosine<0.4)throw new Error('SDK Move response is not the requested world direction; stopped, no guessed fallback');\n    }\n    function auditJump(p,grounded){\n        const a=jumpAudit.last;if(!a||a.finished||!p)return;\n        if(!valid(character)||Number(character.GetInstanceID())!==a.character){a.finished=true;a.aborted=true;return;}\n        a.peakY=Math.max(a.peakY,p.y);a.horizontalMetres=flat(a.from,p);\n        if(!a.airborne&&(grounded===false||p.y>a.from.y+0.14)){a.airborne=true;jumpAudit.airborneObserved++;}\n        if(a.airborne&&grounded&&now()-a.at>180){a.finished=true;a.landed=true;a.durationMs=now()-a.at;jumpAudit.landingsObserved++;}\n        else if(now()-a.at>3200){a.finished=true;a.landed=false;a.durationMs=now()-a.at;}\n    }\n    function threatSnapshot(){\n        const available=!!(scriptAlive(N)&&N.enabled&&valid(N.gameObject)&&N.gameObject.activeInHierarchy&&N._img&&N._lostAlert&&typeof N.Chased==='function');\n        if(!available)return{available:false,pursued:false,ghosts:[],positions:[],leaving:0,lossSerial:lossSerial,lostConfirmed:false};\n        const pursued=!!N.Chased(),chasers=Array.isArray(N._chasers)?N._chasers:[],leaving=Array.isArray(N._leaving)?N._leaving:[];\n        // This is the SAME state that raises the game's actual \"off me\" LostText. A lure shares that Text but is NOT a loss.\n        const lost=!!(N._lostOn&&!N._lureOn&&!pursued&&chasers.length===0&&leaving.length===0),lt=Number(N._lostT)||0;\n        const ctx=liveContext(),observed=threatObserver?threatObserver.poll():null;\n        if(lossContext!==ctx){lossContext=ctx;lastLost=lost;lastLostTime=lt;lossEvidence=null;observedLoss=observed?observed.serial:0;}\n        if(observed&&observed.integrity&&observed.last&&observed.last.context===ctx&&observed.serial>observedLoss){\n            observedLoss=observed.serial;lossSerial++;lossEvidence={at:observed.last.at,proof:observed.last.proof,context:ctx};\n        }\n        if(lost&&(!lastLost||lt+0.05<lastLostTime)&&(!lossEvidence||now()-lossEvidence.at>800)){\n            lossSerial++;lossEvidence={at:now(),proof:'NoticeFlash.Lost/LostText',context:ctx};\n        }\n        lastLost=lost;lastLostTime=lt;\n        if(!scriptAlive(ghostClient)&&now()>=nextGhostLookup){nextGhostLookup=now()+1000;ghostClient=component('Hunt/GhostClient');}\n        const rendered=scriptAlive(N._ghosts)?N._ghosts:ghostClient,ids=[],positions=[];\n        for(const c of chasers.concat(leaving)){\n            const id=Number(c.ghost);if(!Number.isFinite(id)||ids.indexOf(id)>=0)continue;ids.push(id);\n            // Only the original local-player HUD's chasers, using models already drawn by GhostClient. No global radar/packets.\n            const v=scriptAlive(rendered)?rendered.Ghost(id):null;\n            if(scriptAlive(v)&&valid(v.transform)){const p=point(v.transform);if(Number.isFinite(p.x)&&Number.isFinite(p.z))positions.push({id:id,x:p.x,z:p.z});}\n        }\n        const evidence=!!(lossEvidence&&lossEvidence.context===ctx&&now()-lossEvidence.at<30000&&!pursued&&!leaving.length);\n        return{available:true,pursued:pursued,ghosts:ids,positions:positions,leaving:leaving.length,lossSerial:lossSerial,\n            lostConfirmed:lost||evidence,lossProof:evidence?lossEvidence.proof:lost?'NoticeFlash.Lost/LostText':null,lossAgeMs:evidence?now()-lossEvidence.at:null};\n    }\n    function finaleThreatSnapshot(s){\n        const no=reason=>({available:false,running:false,source:'ChaseDirector._ghosts.Visuals',reason:reason,positions:[],nearestMetres:null,at:now(),context:keyContext(s)});\n        if(!finishRequested||s.phase!=='chase'||!s.generatorOn||!s.position||keyContext(s)!==liveContext())return no('not-current-enabled-finale');\n        if(!scriptAlive(obstacleDirector)&&now()>=nextObstacleLookup){nextObstacleLookup=now()+1000;obstacleDirector=component('Hunt/ChaseDirector');}\n        const cd=obstacleDirector,net=I._net;\n        if(!scriptAlive(cd)||!cd.gameObject.activeInHierarchy||cd.enabled===false||typeof cd.IsRunning!=='function'||!cd.IsRunning()||typeof cd.InCut!=='function'||cd.InCut())return no('original-finale-not-running');\n        const state=net&&typeof net.LastState==='function'?net.LastState():null;\n        if(!state||state.phase!=='chase'||Number(state.round)!==s.round)return no('original-finale-state-not-current');\n        const gc=cd._ghosts;if(!scriptAlive(gc)||typeof gc.Visuals!=='function')return no('original-finale-visuals-unavailable');\n        try{\n            const all=gc.Visuals();if(!Array.isArray(all)||all.length>32)return no('invalid-or-excess-finale-visuals');\n            const positions=[];\n            for(const v of all){\n                if(!scriptAlive(v)||!v.gameObject.activeInHierarchy||!valid(v.transform)||typeof v.Id!=='function')return no('unlocated-current-finale-monster');\n                const id=Number(v.Id()),p=point(v.transform);\n                if(!Number.isFinite(id)||![p.x,p.y,p.z].every(Number.isFinite)||positions.some(t=>t.id===id))return no('invalid-current-finale-monster');\n                positions.push({id:id,x:p.x,y:p.y,z:p.z});\n            }\n            return{available:true,running:true,source:'ChaseDirector._ghosts.Visuals',positions:positions,nearestMetres:positions.length?Math.min(...positions.map(p=>flat(p,s.position))):null,\n                at:now(),frame:teleportFrame(),context:keyContext(s)};\n        }catch(e){return no('original-finale-visuals-read-failed');}\n    }\n    function snapshot(){\n        character=currentCharacter();\n        const active=valid(character)&&valid(I.gameObject)&&I.gameObject.activeInHierarchy&&I.enabled&&valid(F.gameObject)&&valid(B.gameObject)&&valid(G.gameObject);\n        const p=valid(character)?point(character.transform):null,cc=valid(character)?character.characterController:null;\n        auditTeleport(p);\n        const jumpGrounded=valid(cc)?cc.isGrounded===true:false;auditJump(p,jumpGrounded);\n        if(!(typeof Lock.MoveHeld==='function'?Lock.MoveHeld():Lock.LockedBut([]))&&!F.Out()&&!F.Riding())auditMovement(p);\n        if(!I.DrawerBusy())ownedDrawer=null;\n        const target=I._target,button=I._button;\n        const genPos=target&&target.kind===BoilerModule.TARGET_GEN&&String(target.id)==='gen'?anchorPosition(target):null;\n        const buttonComponent=ordinaryButton(),locked=!!(typeof Lock.MoveHeld==='function'?Lock.MoveHeld():Lock.LockedBut([]));\n        const ep={x:M.X(M.elevator[0]),z:M.Z(M.elevator[1])};\n        const hideBusy=!!I.HideBusy(),hideAnchor=I._hide&&I._hide._anchor?String(I._hide._anchor.id):null;\n        if(!hideBusy){ownedHide=null;ownedHideAt=0;}\n        const s={available:!!active,known:!!F.Known(),round:Number(F.Round()),stage:String(M.stage),mapVersion:Number(Scenes.Version),\n            character:valid(character)?Number(character.GetInstanceID()):null,phase:String(F.Phase()),out:!!F.Out(),caught:!!F.Caught(),\n            ownEscape:!!G._escaped,loading:!!F.LoadingStage(),unloading:!!Scenes.Unloading,riding:!!F.Riding(),\n            down:!!(I._net&&D.DownOf(I._net.MySid())>0),locked:locked,position:p,threat:threatSnapshot(),\n            room:p?Grid.RoomAt(p.x,p.z):'',jumpGrounded:jumpGrounded,jumpAvailable:!!(valid(cc)&&typeof character.Jump==='function'),found:Number(B._found)||0,need:Number(B._need)||0,\n            doorOpen:!!B._open,generatorOn:!!B._on,generatorHold:Number(B._hold)||0,holding:!!B.Holding(),\n            holdTargetValid:!!(genPos&&p&&flat(p,genPos)<1.6&&valid(button)&&button.activeInHierarchy&&valid(buttonComponent)&&buttonComponent.IsInteractable()&&I._finger===true&&!locked&&!I.DrawerBusy()&&!I.HideBusy()),\n            hideBusy:hideBusy,hideOwned:!!(ownedHide&&hideBusy&&hideAnchor===ownedHide),hideOwnedAt:ownedHideAt,hideSettled:!!(I._hide&&I._hide.Settled()),hideAnchor:hideAnchor,\n            drawerBusy:!!I.DrawerBusy(),drawerAnchor:I._drawer&&I._drawer._anchor?String(I._drawer._anchor.id):null,\n            drawerResult:I._drawer?Number(I._drawer._r)||0:0,drawerClosed:function(id){return I._drawers[id]===0;},\n            inExit:!!(p&&flat(p,ep)<0.6)};\n        s.keyFilter=readKeyLocations(s);s.drawerKeyAllowed=id=>keyPermits(id,s);\n        s.finaleThreat=finaleThreatSnapshot(s);\n        s.rescueTeleport={enabled:teleportRequested,supported:teleportAPI,cooldownRemainingMs:Math.max(0,2500-(now()-lastTeleportAt)),finishCooldownRemainingMs:Math.max(0,500-(now()-lastTeleportAt)),pending:!!(teleportAudit.last&&teleportAudit.last.pending),last:teleportAudit.last};\n        s.exitPassEnabled=!!(exitCollision&&(s.phase==='chase'||s.generatorOn));return s;\n    }\n    function graph(s){\n        const blocks=Array.isArray(G._blocks)?G._blocks:[],risen=Array.isArray(G._risen)?G._risen:[];\n        const signature=[s.stage,s.mapVersion,s.phase,G._doorMask,s.doorOpen,s.exitPassEnabled,\n            JSON.stringify(blocks.map(x=>x&&x.rect)),JSON.stringify(risen.map(x=>x&&[x.x,x.z])),JSON.stringify(G._lane)].join('|');\n        if(routeCache&&routeCache.signature===signature)return routeCache;\n        const mask=String(G._doorMask||'');if(mask.length!==M.doors.length)throw new Error('Current server door mask is not ready');\n        const r=new R(),blocked=[];\n        if(s.phase==='chase'){\n            for(let row=0;row<M.rows;row++)for(let col=0;col<M.cols;col++){\n                const x=M.X(col),z=M.Z(row);\n                if(blocks.some(b=>b&&(!s.exitPassEnabled||b.kind==='fall')&&b.rect&&b.rect.length>=4&&x>=b.rect[0]-0.2&&x<=b.rect[2]+0.2&&z>=b.rect[1]-0.2&&z<=b.rect[3]+0.2)||\n                    risen.some(b=>b&&Math.abs(x-Number(b.x))<1.0&&Math.abs(z-Number(b.z))<1.0))blocked.push(R.Index(col,row));\n            }\n        }\n        // Only our private route ignores solid doors/blocks in explicit EXIT PASS. No game/server mask is written.\n        r.Set(0,s.exitPassEnabled?'1'.repeat(mask.length):s.phase==='chase'?R.FinaleMask(mask):mask,!!s.doorOpen,blocked,s.phase==='chase'&&!s.exitPassEnabled,[],[]);\n        routeCache={signature:signature,route:r};pathCache=null;return routeCache;\n    }\n    function distances(r,seed){\n        const dist=Array(M.cols*M.rows).fill(-1),q=[];if(r.Walkable(seed)){dist[seed]=0;q.push(seed);}\n        for(let k=0;k<q.length;k++)for(const j of r._adj[q[k]])if(dist[j]<0&&r.Walkable(j)){dist[j]=dist[q[k]]+1;q.push(j);}\n        return dist;\n    }\n    function candidates(a,allAround){\n        const p=anchorPosition(a);if(!p)return[];const out=[];\n        for(const yaw of allAround?[0,90,180,270]:[a.yaw]){\n            const f=Anchor.default.Dir(yaw);\n            for(const length of [1.1,0.9,1.3])for(const side of [0,-0.35,0.35,-0.6,0.6])out.push({x:p.x+f.x*length+f.z*side,y:p.y,z:p.z+f.z*length-f.x*side});\n        }\n        return out;\n    }\n    function liveContext(){\n        const ch=currentCharacter();return[Number(F.Round()),String(M.stage),Number(Scenes.Version),valid(ch)?Number(ch.GetInstanceID()):null].join('|');\n    }\n    function doorCandidates(a){\n        const p=anchorPosition(a);if(!p)return[];\n        const raw=typeof B.DoorFace==='function'?B.DoorFace():null;\n        const leaf=raw&&Number.isFinite(Number(raw.x))&&Number.isFinite(Number(raw.z))?{x:Number(raw.x),z:Number(raw.z)}:null;\n        const nx=leaf?p.x-leaf.x:0,nz=leaf?p.z-leaf.z:0,n=Math.hypot(nx,nz),out=[];\n        if(leaf&&n>0.03){\n            const x=nx/n,z=nz/n;\n            for(const length of [0.45,0.8,0,-0.2])for(const side of [0,-0.4,0.4,-0.75,0.75]){\n                const q={x:p.x+x*length+z*side,y:p.y,z:p.z+z*length-x*side};\n                if(flat(q,p)<1.48&&(q.x-leaf.x)*nx+(q.z-leaf.z)*nz>0.04)out.push(q);\n            }\n        }else out.push(p,...candidates(a,true));\n        return out.filter(q=>flat(q,p)<1.5);\n    }\n    function target(kind,s,skipped){\n        const c=graph(s),r=c.route,cell=R.CellAt(s.position.x,s.position.z),dist=distances(r,cell);\n        if(kind==='drawer'||kind==='generator'){\n            let best=null,fallback=null;const all=kind==='drawer'?Anchor.default.All():[B.GenAnchor()];\n            for(const a of all){\n                if(!a||(kind==='drawer'&&(a.kind!==Anchor.ANCHOR_DRAWER||I._drawers[a.id]!==0||skipped[a.id]||!keyPermits(String(a.id),s))))continue;\n                const origin=anchorPosition(a);if(!origin)continue;\n                // Generator Mark has synthetic yaw=0, so choose a reachable side, not a guessed prop orientation.\n                for(const p of candidates(a,kind==='generator')){\n                    const ci=R.CellAt(p.x,p.z);if(ci<0||!r.Walkable(ci)||!r.Sees(R.LaneX(ci),R.LaneZ(ci),p.x,p.z,0.1))continue;\n                    const unreachable=dist[ci]<0;\n                    if(unreachable&&(!teleportRequested||kind==='generator'&&(!B.GenUsable()||!s.doorOpen||s.phase!=='boiler')))continue;\n                    const score=(unreachable?0:dist[ci]*M.cell)+flat(s.position,p)*0.12;\n                    const g={kind:kind,id:String(a.id),point:p,anchor:origin,nativeKind:kind==='drawer'?a.kind:BoilerModule.TARGET_GEN,\n                        score:score,approachHistory:[p],routeUnreachable:unreachable};\n                    // Prefer walking to any reachable drawer. Only if none exists may the requested\n                    // rescue policy retain this valid intended goal for landing-checked SDK recovery.\n                    if(unreachable){if(!fallback||score<fallback.score)fallback=g;}\n                    else if(!best||score<best.score)best=g;\n                }\n            }\n            return best||fallback;\n        }\n        if(kind==='door'){\n            const a=B.DoorAnchor(),p=anchorPosition(a);if(!p)return null;let best=null,fallback=null;\n            for(const q of doorCandidates(a)){\n                const ci=R.CellAt(q.x,q.z);if(ci<0||!r.Walkable(ci)||!r.Sees(R.LaneX(ci),R.LaneZ(ci),q.x,q.z,0.08))continue;\n                const unreachable=dist[ci]<0;\n                if(unreachable&&(!teleportRequested||!B.DoorUsable()||s.need<=0||s.found<s.need))continue;\n                const score=(unreachable?0:dist[ci]*M.cell)+flat(s.position,q),candidate={point:q,score:score,unreachable:unreachable};\n                if(unreachable){if(!fallback||score<fallback.score)fallback=candidate;}\n                else if(!best||score<best.score)best=candidate;\n            }\n            best=best||fallback;if(!best)return null;\n            const face=typeof B.DoorFace==='function'?B.DoorFace():null;\n            return{kind:kind,id:String(a.id),point:best.point,anchor:p,facingPoint:face||p,nativeKind:BoilerModule.TARGET_DOOR,routeUnreachable:best.unreachable,approachHistory:[best.point]};\n        }\n        if(kind==='exit')return{kind:kind,id:'elevator',point:{x:M.X(M.elevator[0]),y:s.position.y,z:M.Z(M.elevator[1])},anchor:null,nativeKind:0};\n        return null;\n    }\n    function reapproach(g,s){\n        if(!g||['drawer','generator','hide','door'].indexOf(g.kind)<0)return false;\n        const a=g.kind==='generator'?B.GenAnchor():g.kind==='door'?B.DoorAnchor():Anchor.default.All().find(a=>a&&String(a.id)===g.id&&a.kind===g.nativeKind);\n        if(!a)return false;const r=graph(s).route,dist=distances(r,R.CellAt(s.position.x,s.position.z)),history=g.approachHistory||[g.point];\n        let best=null;\n        for(const p of g.kind==='door'?doorCandidates(a):candidates(a,g.kind==='generator')){\n            const ci=R.CellAt(p.x,p.z);\n            if(ci<0||dist[ci]<0||!r.Walkable(ci)||history.some(q=>flat(q,p)<0.32)||flat(g.point,p)<0.4)continue;\n            if(!r.Sees(R.LaneX(ci),R.LaneZ(ci),p.x,p.z,0.1))continue;\n            const score=dist[ci]*M.cell+flat(s.position,p);if(!best||score<best.score)best={point:p,score:score};\n        }\n        if(!best)return false;g.point=best.point;delete g.safePoints;delete g.detour;history.push(best.point);g.approachHistory=history;interactionAudit.reapproaches++;pathCache=null;return true;\n    }\n    function closeThreatEgress(s,ctx,r){\n        // Live D_h1 regression: coarse grid-centre clearance rejected every long route while a\n        // short, directly AWAY ground step was still possible. Never stand solely for that score.\n        if(!s||!s.position||s.locked||s.riding||s.out||s.down||s.caught||s.loading||s.unloading||s.drawerBusy||s.hideBusy||ownedHold||B.Holding())return null;\n        const threats=(ctx.positions||[]).filter(t=>t&&Number.isFinite(t.x)&&Number.isFinite(t.z)).slice(0,6),p=s.position;\n        if(!threats.length)return null;\n        const before=threats.map(t=>flat(p,t)),nearest=Math.min(...before);\n        if(nearest>8)return null;\n        const candidates=[];\n        for(let a=0;a<360;a+=30)for(const length of [1.4,0.9,0.6]){\n            const angle=a*Math.PI/180,dx=Math.cos(angle)*length,dz=Math.sin(angle)*length;\n            const end={x:p.x+dx,z:p.z+dz,fixed:true},cell=R.CellAt(end.x,end.z);\n            if(cell<0||!r.Walkable(cell)||!r.Sees(p.x,p.z,end.x,end.z,0.20))continue;\n            let safe=true;\n            for(const share of [0.25,0.5,0.75,1]){\n                const q={x:p.x+dx*share,z:p.z+dz*share};\n                if(threats.some((t,k)=>flat(q,t)<Math.min(4,before[k]-0.05))){safe=false;break;}\n            }\n            const clearance=Math.min(...threats.map(t=>flat(end,t)));\n            if(!safe||clearance<nearest+0.25)continue;\n            const d=ctx.direction,dn=d?Math.hypot(d.x,d.z):0;\n            const continuity=dn>0?(dx*d.x+dz*d.z)/(length*dn):0;\n            candidates.push({point:end,cell:cell,dx:dx,dz:dz,length:length,clearance:clearance,score:clearance*2+length*0.2+continuity*0.15});\n        }\n        candidates.sort((a,b)=>b.score-a.score);\n        // Bound expensive Unity casts. No obstacle/floor/controller/gravity setting is changed.\n        for(const c of candidates.slice(0,8)){\n            if(!physicalClear(p,c.dx,c.dz,c.length))continue;\n            return{cell:c.cell,firstCell:c.cell,points:[c.point],threats:threats,occluded:threats.every(t=>!r.Sees(t.x,t.z,c.point.x,c.point.z,0)),\n                clearance:c.clearance,trapped:null,closeThreatEgress:true,egressFromMetres:nearest};\n        }\n        return null;\n    }\n    function escapeGoal(s,context){\n        const r=graph(s).route,shelters=[],dist=distances(r,R.CellAt(s.position.x,s.position.z));\n        for(const a of Anchor.default.All()){\n            if(!a||a.kind!==Anchor.ANCHOR_HIDE||(I._shut||[]).indexOf(a.id)>=0||(context.shelterSkipped||{})[a.id])continue;\n            const origin=anchorPosition(a);if(!origin)continue;let best=null;\n            for(const p of candidates(a,false)){\n                const ci=R.CellAt(p.x,p.z);if(ci<0||dist[ci]<0||!r.Walkable(ci)||!r.Sees(R.LaneX(ci),R.LaneZ(ci),p.x,p.z,0.1))continue;\n                const score=dist[ci]*M.cell+flat(s.position,p)*0.2;\n                if(!best||score<best.score)best={point:p,score:score};\n            }\n            if(best)shelters.push({kind:'hide',id:String(a.id),point:best.point,anchor:origin,nativeKind:a.kind,approachHistory:[best.point]});\n        }\n        const ctx=Object.assign({},context,{shelters:shelters,avoidFirst:context.stuck?lastEscapeFirst:null});\n        let result=fridmanPlanEscape(r,M,R,s.position,ctx);\n        if(!result&&(ctx.avoidFirst!=null||(ctx.avoidFirsts||[]).length))result=fridmanPlanEscape(r,M,R,s.position,Object.assign({},ctx,{avoidFirst:null,avoidFirsts:[]}));\n        if(!result)result=closeThreatEgress(s,ctx,r);\n        if(!result||!result.points.length)return null;\n        lastEscapeFirst=result.firstCell;const p=result.points[result.points.length-1];\n        const base=result.shelter||{kind:'flee',id:'escape-'+(++escapeSequence),anchor:null};\n        return Object.assign({},base,{cell:result.cell,firstCell:result.firstCell,threatsAt:context.positionsAt||now(),point:{x:p.x,y:s.position.y,z:p.z},safePoints:result.points,\n            threats:result.threats,occluded:result.occluded,clearance:result.clearance,trapped:result.trapped,escapeRoute:true,\n            closeThreatEgress:!!result.closeThreatEgress,egressFromMetres:result.egressFromMetres,\n            emergencyShelter:!!result.emergencyShelter,shelterOptions:shelters.map(h=>({id:h.id,point:h.point,metres:flat(s.position,h.point)})).sort((a,b)=>a.metres-b.metres).slice(0,6)});\n    }\n    function gridPath(r,from,to,exact){\n        if(from<0||to<0||!r.Walkable(from)||!r.Walkable(to))return null;\n        r._dist=distances(r,to); // This is a NEW, bot-owned pure FloorRoute object, never the game's object.\n        const path=r.From(from);if(!path)return null;\n        const points=path.x.map((x,i)=>({x:x,z:path.z[i],fixed:!!path.fixed[i]})),last=points[points.length-1];\n        if(!last||!r.Sees(last.x,last.z,exact.x,exact.z,0.1))return null;\n        points.push({x:exact.x,z:exact.z,fixed:true});return points;\n    }\n    function plan(g,s,override){\n        const c=override||graph(s),r=c.route,from=R.CellAt(s.position.x,s.position.z),to=R.CellAt(g.point.x,g.point.z);\n        if(g.escapeRoute&&Array.isArray(g.safePoints))return{signature:c.signature,id:g.id,kind:g.kind,points:g.safePoints,index:0,route:r,lane:false};\n        const laneInput=override?override.lane:G._lane;\n        const hasLane=g.kind==='exit'&&Array.isArray(laneInput)&&laneInput.length>=4;\n        let points=[];\n        if(hasLane){\n            const lane=[];for(let i=0;i+1<laneInput.length;i+=2)lane.push({x:Number(laneInput[i]),z:Number(laneInput[i+1]),fixed:true});\n            let nearest=0,best=Infinity;\n            for(let i=0;i+1<lane.length;i++){\n                const a=lane[i],b=lane[i+1],dx=b.x-a.x,dz=b.z-a.z,ll=dx*dx+dz*dz;\n                const t=ll>0?Math.max(0,Math.min(1,((s.position.x-a.x)*dx+(s.position.z-a.z)*dz)/ll)):0;\n                const p={x:a.x+dx*t,z:a.z+dz*t,fixed:true},dd=flat(s.position,p);\n                if(dd<best){best=dd;nearest=i;points=[p];}\n            }\n            points=points.concat(lane.slice(nearest+1));\n            const last=points[points.length-1],tail=gridPath(r,R.CellAt(last.x,last.z),to,g.point);if(!tail)return null;\n            points=points.concat(tail);\n        }else{points=gridPath(r,from,to,g.point);if(!points)return null;}\n        return{signature:c.signature,id:g.id,kind:g.kind,points:points,index:0,route:r,lane:hasLane,lanePoints:hasLane?laneInput:null,laneHalf:override?override.laneHalf:Number(G._laneHalf)||0.8};\n    }\n    function physicalClear(p,dx,dz,length){\n        const n=Math.hypot(dx,dz);if(n<1e-6)return true;\n        for(const height of [0.55,1.15]){\n            const hits=U.Physics.SphereCastAll(vec(p.x,p.y+height,p.z),0.24,vec(dx/n,0,dz/n),length,1,U.QueryTriggerInteraction.Ignore);\n            for(const h of hits)if(h.collider&&!h.collider.isTrigger&&Number(h.distance)<=length&&!(exitCollision&&exitCollision.canPass(h.collider)))return false;\n        }\n        return true;\n    }\n    function prepareExitPass(s,dx,dz,reach){\n        if(!s.exitPassEnabled||!exitCollision)return false;\n        const cc=valid(character)?character.characterController:null,n=Math.hypot(dx,dz),p=s.position;\n        if(!valid(cc)||cc.isGrounded!==true||n<0.01||s.locked||s.down||s.caught||s.out||s.loading||s.unloading||s.riding||s.drawerBusy||s.hideBusy||ownedHold){\n            exitCollision.release('exit-control-invalid');lastExitProbe=null;return false;\n        }\n        const ux=dx/n,uz=dz/n,ctx=keyContext(s),stamp=now();\n        if(lastExitProbe&&lastExitProbe.context===ctx&&stamp-lastExitProbe.at<70&&flat(lastExitProbe.point,p)<0.20&&lastExitProbe.ux*ux+lastExitProbe.uz*uz>0.985)return true;\n        const supports=[],end=Math.max(0.85,reach+0.2);let groundReady=true;\n        // Near-foot rays, not rays from above the furniture: a desk top must not masquerade as the floor.\n        for(const along of [0,end/2,end])for(const side of [-0.24,0,0.24]){\n            const x=p.x+ux*along+uz*side,z=p.z+uz*along-ux*side;\n            const hits=Array.from(U.Physics.RaycastAll(vec(x,p.y+0.24,z),vec(0,-1,0),0.70,1,U.QueryTriggerInteraction.Ignore));\n            const good=hits.filter(h=>h.collider&&!h.collider.isTrigger&&h.point&&h.normal&&Number(h.normal.y)>=0.65&&Number(h.point.y)>=p.y-0.35&&Number(h.point.y)<=p.y+0.22);\n            if(!good.length)groundReady=false;for(const h of good)if(!supports.some(c=>Number(c.GetInstanceID())===Number(h.collider.GetInstanceID())))supports.push(h.collider);\n        }\n        const candidates=Array.from(U.Physics.OverlapSphere(vec(p.x,p.y+0.9,p.z),2.5,-1,U.QueryTriggerInteraction.Ignore));\n        const ok=exitCollision.prepare({enabled:true,character:cc,grounded:true,groundReady:groundReady,supports:supports,candidates:candidates,position:p,context:ctx});\n        lastExitProbe=ok?{at:stamp,point:{x:p.x,z:p.z},ux:ux,uz:uz,context:ctx}:null;return ok;\n    }\n    function laneDistance(p,points){\n        let best=Infinity;const a=points||G._lane;\n        for(let i=0;i+3<a.length;i+=2){\n            const dx=Number(a[i+2])-Number(a[i]),dz=Number(a[i+3])-Number(a[i+1]),ll=dx*dx+dz*dz;\n            const t=ll>0?Math.max(0,Math.min(1,((p.x-Number(a[i]))*dx+(p.z-Number(a[i+1]))*dz)/ll)):0;\n            best=Math.min(best,Math.hypot(p.x-Number(a[i])-dx*t,p.z-Number(a[i+1])-dz*t));\n        }\n        return best;\n    }\n    function steer(path,s,goal){\n        const p=s.position;let k=path.index;\n        while(k<path.points.length&&flat(p,path.points[k])<0.3)k++;\n        path.index=k;if(k>=path.points.length)return{state:'arrived',remaining:flat(p,goal.point),waypoint:k};\n        if(!path.lane){\n            let chosen=k;\n            for(let j=k+1;j<Math.min(path.points.length,k+5);j++){\n                if(path.points[j-1].fixed)break;\n                const q=path.points[j];if(!path.route.Sees(p.x,p.z,q.x,q.z,0.25))break;chosen=j;\n            }\n            k=chosen;path.index=k;\n        }\n        const q=path.points[k],dx=q.x-p.x,dz=q.z-p.z,n=Math.hypot(dx,dz);\n        if(n<0.02){stopMove();return{state:'moving',remaining:flat(p,goal.point),waypoint:k};}\n        let remaining=n;for(let j=k;j+1<path.points.length;j++)remaining+=flat(path.points[j],path.points[j+1]);\n        const ux=dx/n,uz=dz/n;let direction=null;\n        const lanePoints=path.lanePoints||G._lane,laneHalf=Number(path.laneHalf)||Number(G._laneHalf)||0.8;\n        const laneMargin=path.originalFinaleRoute?Math.max(0.05,laneHalf-Math.max(0.34,Number(character.characterController.radius)+0.04)):Math.max(0.25,laneHalf-0.34);\n        const laneRestricted=path.lane&&Grid.RoomAt(p.x,p.z)!=='ELV'&&p.x>Number(lanePoints[lanePoints.length-2])+0.3;\n        for(const angle of [0,30,-30,60,-60,90,-90]){\n            const rad=angle*Math.PI/180,c=Math.cos(rad),sn=Math.sin(rad),x=ux*c-uz*sn,z=ux*sn+uz*c,reach=Math.min(0.6,Math.max(0.28,n));\n            const end={x:p.x+x*reach,z:p.z+z*reach};\n            if(!path.route.Sees(p.x,p.z,end.x,end.z,0.20))continue;\n            if(laneRestricted&&laneDistance(end,lanePoints)>laneMargin&&laneDistance(end,lanePoints)>=laneDistance(p,lanePoints)-0.04)continue;\n            if(goal.escapeRoute){\n                const threats=s.threat&&s.threat.positions&&s.threat.positions.length?s.threat.positions:(goal.threats||[]);\n                if(threats.some(t=>{const before=flat(p,t),after=flat(end,t);return after<Math.min(2.5,before-0.1);}))continue;\n            }\n            if(s.exitPassEnabled&&goal.kind==='exit'&&!prepareExitPass(s,x,z,reach))continue;\n            if(!physicalClear(p,x,z,reach))continue;direction={x:x,z:z};break;\n        }\n        if(direction)move(direction.x,direction.z,goal.escapeRoute?1:(n<0.8?0.45:1));else stopMove();\n        return{state:'moving',remaining:remaining,waypoint:k,steeringBlocked:!direction};\n    }\n    function recoverNavigation(g,s){\n        if(!g||!s||!s.position||s.locked||s.riding||s.drawerBusy||s.hideBusy||ownedHold)return false;\n        recoveryAudit.requests++;const r=graph(s).route,p=s.position;\n        const aim=pathCache&&pathCache.id===g.id&&pathCache.points[pathCache.index]||g.point;\n        let dx=aim.x-p.x,dz=aim.z-p.z,n=Math.hypot(dx,dz);if(n<0.1){dx=g.point.x-p.x;dz=g.point.z-p.z;n=Math.hypot(dx,dz);}if(n<0.1)return false;\n        const attempt=g.detourAttempts||0;g.detourAttempts=attempt+1;const history=g.detourHistory||[];\n        const angles=attempt%2?[-60,60,-90,90,-120,120,180]:[60,-60,90,-90,120,-120,180];let best=null;\n        for(const angle of angles)for(const length of [1.4,0.9,1.9,0.6]){\n            const a=angle*Math.PI/180,x=(dx/n*Math.cos(a)-dz/n*Math.sin(a))*length,z=(dx/n*Math.sin(a)+dz/n*Math.cos(a))*length;\n            const end={x:p.x+x,z:p.z+z,fixed:true};\n            if(!r.Sees(p.x,p.z,end.x,end.z,0.20)||!physicalClear(p,x,z,length)||history.some(q=>flat(end,q)<0.4))continue;\n            if(g.kind==='exit'&&Array.isArray(G._lane)&&G._lane.length>=4&&laneDistance(end)>Math.max(0.25,(Number(G._laneHalf)||0.8)-0.34)&&laneDistance(end)>=laneDistance(p)-0.04)continue;\n            const threats=s.threat&&s.threat.positions||[];\n            if(g.escapeRoute&&threats.some(t=>flat(end,t)<Math.min(4,flat(p,t)-0.15)))continue;\n            const clearance=threats.length?Math.min(...threats.map(t=>flat(end,t))):8;\n            const score=flat(end,g.point)+Math.abs(angle)*0.006-Math.min(12,clearance)*0.12-length*0.08;\n            if(!best||score<best.score)best={point:end,score:score};\n        }\n        if(!best){recoveryAudit.noSafeDetours++;return false;}\n        g.detour={point:best.point,at:now()};history.push(best.point);g.detourHistory=history.slice(-8);pathCache=null;\n        recoveryAudit.detours++;recoveryAudit.last={at:now(),id:g.id,from:{x:p.x,z:p.z},point:best.point};return true;\n    }\n    function tryJump(g,s){\n        const time=now();if(time<nextJumpProbe||time-lastJumpAt<2200)return false;nextJumpProbe=time+400;\n        if(s&&s.exitPassEnabled)return false; // Ground-only exit passage does not toggle collision while airborne.\n        if(!g||!s||!s.position||!s.jumpAvailable||!s.jumpGrounded||s.locked||s.riding||s.out||s.down||s.caught||s.loading||s.unloading||\n            I.DrawerBusy()||I.HideBusy()||ownedHold||B.Holding()||F.Out()||F.Riding()||Lock.MoveHeld())return false;\n        if(!valid(character)||typeof character.Jump!=='function')return false;\n        const cc=character.characterController;if(!valid(cc)||cc.isGrounded!==true)return false;\n        const p=s.position,r=graph(s).route,q=g.detour?g.detour.point:(pathCache&&pathCache.id===g.id&&pathCache.points[pathCache.index])||g.point;\n        const dx=q.x-p.x,dz=q.z-p.z,n=Math.hypot(dx,dz);if(n<0.35)return false;\n        const ux=dx/n,uz=dz/n,length=Math.min(1.15,n),end={x:p.x+ux*length,z:p.z+uz*length};\n        // Jump may clear low furniture, never a shut map edge, a dangerous lane or a wall/head obstruction.\n        if(!r.Sees(p.x,p.z,end.x,end.z,0.20))return false;\n        if(pathCache&&pathCache.lane&&laneDistance(end)>Math.max(0.25,(Number(G._laneHalf)||0.8)-0.34))return false;\n        const threats=s.threat&&s.threat.positions||[];\n        if(g.escapeRoute&&threats.some(t=>flat(end,t)<Math.min(4,flat(p,t)-0.15)))return false;\n        function hits(origin,direction,reach){return Array.from(U.Physics.SphereCastAll(origin,0.23,direction,reach,1,U.QueryTriggerInteraction.Ignore)).filter(h=>h.collider&&!h.collider.isTrigger&&Number(h.distance)<=reach);}\n        if(hits(vec(p.x,p.y+1.5,p.z),vec(0,1,0),0.7).length)return false;\n        for(const height of [1.45,1.95])if(hits(vec(p.x,p.y+height,p.z),vec(ux,0,uz),length).length)return false;\n        const landing=hits(vec(end.x,p.y+2.0,end.z),vec(0,-1,0),2.65).some(h=>h.point&&Number.isFinite(Number(h.point.y))&&\n            Number(h.point.y)>=p.y-0.55&&Number(h.point.y)<=p.y+0.95&&(!h.normal||Number(h.normal.y)>0.5));\n        if(!landing)return false;\n        character.Jump();move(ux,uz,1);lastJumpAt=time;jumpAudit.requests++;\n        jumpDrive={at:time,goal:g.id,context:liveContext(),ux:ux,uz:uz};\n        jumpAudit.last={at:time,character:Number(character.GetInstanceID()),goal:g.id,from:{x:p.x,y:p.y,z:p.z},peakY:p.y,horizontalMetres:0,airborne:false,finished:false,landed:false};return true;\n    }\n    function navigate(g,s){\n        const cache=graph(s),strictExit=obstacleRequested&&g.kind==='exit'&&s.phase==='chase'&&s.generatorOn;\n        const crow=obstacleDirector&&obstacleDirector._crowPath;\n        const pathSignature=cache.signature+(strictExit?'|original-finale-route|'+String(crow&&crow._half):'');\n        if(jumpDrive){\n            const a=jumpDrive,age=now()-a.at;\n            if(a.goal!==g.id||a.context!==liveContext()||age>850||(age>250&&s.jumpGrounded)||s.locked||s.riding||s.out||s.down||s.caught||s.drawerBusy||s.hideBusy||s.exitPassEnabled)jumpDrive=null;\n            else{\n                // The previous recovery supplied Move only once: the avatar jumped almost vertically (0.04m).\n                // Continue ordinary collision-respecting input during this bounded, head/landing-checked jump.\n                move(a.ux,a.uz,1);const remaining=flat(s.position,g.point);navInfo={state:'moving',goal:g.id,kind:g.kind,jumpDrive:true,remaining:remaining};\n                return{state:'moving',remaining:remaining,waypoint:-2,steeringBlocked:false};\n            }\n        }\n        if(g.detour&&!strictExit){\n            const detour=g.detour,temporary={kind:g.kind,id:g.id,point:detour.point,escapeRoute:!!g.escapeRoute,threats:g.threats};\n            const result=steer({index:0,points:[detour.point],route:cache.route,lane:false},s,temporary);\n            navInfo={state:'moving',goal:g.id,kind:g.kind,point:g.point,detour:detour.point,steeringBlocked:!!result.steeringBlocked,remaining:result.remaining};\n            if(result.state==='arrived'||now()-detour.at>2200){delete g.detour;pathCache=null;stopMove();}\n            return{state:'moving',remaining:result.remaining+flat(detour.point,g.point),waypoint:-1,steeringBlocked:!!result.steeringBlocked};\n        }\n        if(!pathCache||pathCache.signature!==pathSignature||pathCache.id!==g.id||pathCache.kind!==g.kind){\n            if(strictExit){\n                const model=originalExitHazards(s);pathCache=model.ready?forwardExitObstacleRoute(g,s,model):null;\n                if(pathCache){pathCache.signature=pathSignature;pathCache.originalFinaleRoute=true;}\n            }else pathCache=plan(g,s);\n        }\n        if(!pathCache){navInfo={state:'blocked',goal:g.id,point:g.point};return{state:'blocked',reason:'objective-not-reachable-through-current-open-doors'};}\n        const result=steer(pathCache,s,g),wp=pathCache.points[pathCache.index];\n        navInfo={state:result.state,goal:g.id,kind:g.kind,point:g.point,anchor:g.anchor,waypoint:wp?{x:wp.x,z:wp.z,fixed:wp.fixed}:null,\n            index:pathCache.index,points:pathCache.points.length,originalFinaleRoute:!!pathCache.originalFinaleRoute,laneHalf:pathCache.laneHalf,mapMask:String(G._doorMask||''),steeringBlocked:!!result.steeringBlocked,remaining:result.remaining};\n        return result;\n    }\n    function nearTarget(g,s){return !!(g&&g.anchor&&s.position&&flat(g.anchor,s.position)<1.6);}\n    function ordinaryButton(){return valid(I._button)?I._button.GetComponent($typeof(UI.Button)):null;}\n    function canUse(g,s){\n        interactionAudit.checks++;\n        function no(reason){interactionAudit.rejected[reason]=(interactionAudit.rejected[reason]||0)+1;\n            interactionAudit.last={id:g?g.id:null,kind:g?g.kind:null,reason:reason,distance:g&&g.anchor&&s.position?flat(g.anchor,s.position):null};return false;}\n        if(!g||!nearTarget(g,s))return no('outside-original-reach');\n        if(!valid(I._button)||!I._button.activeInHierarchy)return no('original-button-not-visible');\n        if(I.DrawerBusy()||I.HideBusy()||s.locked)return no('original-input-busy');\n        const a=I._target,p=a?anchorPosition(a):null,button=ordinaryButton();\n        if(!a||!p||String(a.id)!==g.id||a.kind!==g.nativeKind)return no('original-selected-another-target');\n        if(flat(s.position,p)>=1.6||!valid(button)||!button.IsInteractable())return no('original-button-not-interactable');\n        const fresh=I.Pick();if(!fresh||String(fresh.id)!==g.id||fresh.kind!==g.nativeKind)return no('original-fresh-pick-refused');\n        const allowed=g.kind==='drawer'?s.phase==='search'&&I._drawers[g.id]===0&&keyPermits(g.id,s):\n            g.kind==='hide'?(s.phase==='search'||s.phase==='boiler')&&(I._shut||[]).indexOf(g.id)<0:\n            g.kind==='door'?!!B.DoorUsable():g.kind==='generator'?!!B.GenUsable():false;\n        if(!allowed)return no('original-phase-or-objective-not-usable');\n        interactionAudit.accepted++;interactionAudit.last={id:g.id,kind:g.kind,reason:'original-button-and-fresh-pick-ready',distance:flat(g.anchor,s.position)};return true;\n    }\n    function press(g,s){\n        if(!canUse(g,s)||(g.kind==='hide'&&!safeToHide(g,s)))return false;ordinaryButton().onClick.Invoke();\n        // A refused Begin must not reuse an old drawer result as evidence of a new server answer.\n        if(g.kind==='drawer'){const ok=!!(I.DrawerBusy()&&I._drawer._anchor&&String(I._drawer._anchor.id)===g.id&&Number(I._drawer._r)===0);if(ok)ownedDrawer=g.id;return ok;}\n        if(g.kind==='hide'){\n            const accepted=!!(I.HideBusy()&&I._hide&&I._hide._anchor&&String(I._hide._anchor.id)===g.id);\n            if(accepted){ownedHide=g.id;ownedHideAt=now();}return accepted;\n        }\n        return true;\n    }\n    function safeToHide(g,s){\n        let threats=s.threat&&s.threat.positions||[];\n        if(!threats.length&&g.threats&&now()-(g.threatsAt||0)<1800)threats=g.threats;\n        // Quiet HUD permits a normal offered spot, not a fabricated pursuit loss. A current unknown pursuer does not.\n        hideEntryAudit.checks++;\n        const invalidPositions=threats.some(t=>!t||!Number.isFinite(t.x)||!Number.isFinite(t.z));\n        const nearest=threats.length&&!invalidPositions?Math.min(...threats.map(t=>flat(s.position,t))):null;\n        const minimum=g.emergencyShelter?5.5:8.5;\n        let reason='';\n        if(!threats.length){if(!(s.threat&&!s.threat.pursued&&!s.threat.leaving))reason='current-pursuer-position-unknown';}\n        else if(invalidPositions)reason='invalid-pursuer-position';\n        else if(nearest<=minimum)reason='pursuer-too-close-for-bounded-hide';\n        else if(!g.emergencyShelter){const r=graph(s).route;if(threats.some(t=>r.Sees(t.x,t.z,s.position.x,s.position.z,0)))reason='pursuer-grid-line-of-sight';}\n        hideEntryAudit.last={id:g.id,accepted:!reason,reason:reason||'offered-cover-with-distance-margin',nearestMetres:nearest,minimumMetres:minimum,emergency:!!g.emergencyShelter};\n        if(reason)hideEntryAudit.rejected++;else hideEntryAudit.accepted++;return !reason;\n    }\n    function offeredHide(s,skipped){\n        const a=I._target;\n        if(!a||a.kind!==Anchor.ANCHOR_HIDE||(I._shut||[]).indexOf(a.id)>=0||(skipped||{})[a.id])return null;\n        const p=anchorPosition(a);if(!p||!s.position||flat(p,s.position)>=1.6)return null;\n        // Only a currently offered, originally picked hiding spot. No forced target or hidden roster scan.\n        const g={kind:'hide',id:String(a.id),nativeKind:a.kind,anchor:p,point:{x:s.position.x,y:s.position.y,z:s.position.z},\n            threats:s.threat.positions||[],threatsAt:now(),offered:true};\n        return canUse(g,s)&&safeToHide(g,s)?g:null;\n    }\n    function leaveHide(s){\n        const h=I._hide,button=ordinaryButton();\n        if(!ownedHide||!I.HideBusy()||!h||!h.Hidden()||!h._anchor||String(h._anchor.id)!==ownedHide)return false;\n        if(Lock.LockedBut(['hide'])||!valid(I._button)||!I._button.activeInHierarchy||!valid(button)||!button.IsInteractable())return false;\n        // The original offered OUT button is valid inside a hiding spot despite its own normal camera lock.\n        button.onClick.Invoke();return !h.Hidden();\n    }\n    function holdDown(g,s){\n        if(ownedHold||!canUse(g,s)||g.kind!=='generator')return false;\n        const trigger=I._button.GetComponent($typeof(ES.EventTrigger));if(!valid(trigger))return false;\n        const pointer=new ES.PointerEventData(ES.EventSystem.current);pointer.pointerId=-8814;\n        ownedHold={trigger:trigger,pointer:pointer,at:now()};cleanupRetries=0;holdAudit.downs++;holdAudit.lastDownAt=now();\n        trigger.OnPointerDown(pointer);return true;\n    }\n    function cancelDrawer(id,s,reason){\n        const h=I._drawer;\n        if(ownedDrawer!==id||!s||!s.drawerBusy||!h||!h._anchor||String(h._anchor.id)!==id||typeof h.Cancel!=='function')return false;\n        // Controller supplies only its own fresh, accepted Begin anchor; original Cancel releases its own camera.\n        h.Cancel(reason==='bot-danger-teleport'?reason:'bot-stationary-deadline');interactionAudit.cancelledDrawers++;return true;\n    }\n    function teleportFrame(){\n        const nativeFrame=U.Time?Number(U.Time.frameCount):null;\n        return Number.isFinite(nativeFrame)?nativeFrame:Number.isFinite(movementInput.lastFrame)?movementInput.lastFrame:null;\n    }\n    function auditTeleport(p){\n        const a=teleportAudit.last;if(!a||!a.pending)return;\n        const stamp=now();if(stamp<=a.at)return;\n        const ch=currentCharacter();\n        if(!valid(ch)||Number(ch.GetInstanceID())!==a.character||liveContext()!==a.context){\n            a.pending=false;a.state='failed';a.reason='teleport-context-changed';a.observedAt=stamp;teleportAudit.failed++;return;\n        }\n        p=p||point(ch.transform);\n        const frame=teleportFrame(),cc=ch.characterController;\n        if(Number.isFinite(frame)&&frame>a.requestFrame&&valid(cc)&&cc.isGrounded===true&&p&&\n            flat(p,a.to)<=0.6&&Math.abs(p.y-a.to.y)<=0.4&&flat(p,a.from)>=0.65){\n            a.pending=false;a.state='confirmed';a.observedAt=stamp;a.observedFrame=frame;a.observedGrounded=true;a.observed={x:p.x,y:p.y,z:p.z};\n            a.displacementMetres=flat(p,a.from);a.arrivalErrorMetres=flat(p,a.to);a.milliseconds=stamp-a.at;\n            // Local SDK arrival only. It is NEVER a pursuit-loss, drawer result or server escape proof.\n            teleportAudit.confirmed++;\n        }else if(stamp-a.at>=1200){\n            a.pending=false;a.state='failed';a.reason='sdk-body-arrival-not-observed';a.observedAt=stamp;\n            a.observed=p?{x:p.x,y:p.y,z:p.z}:null;teleportAudit.failed++;\n        }\n    }\n    function teleportThreats(s){\n        const t=s&&s.threat;if(!t||!t.available)return null;\n        const all=t.positions||[];\n        if(all.some(p=>!p||!Number.isFinite(p.x)||!Number.isFinite(p.z)))return null;\n        if((t.pursued||t.leaving>0)&&((t.ghosts||[]).some(id=>!all.some(p=>Number(p.id)===Number(id)))||!all.length))return null;\n        if(all.length>32)return null; // Excess pursuers are never silently truncated out of landing safety.\n        return all.slice();\n    }\n    function teleportGoal(g,s){\n        if(!g||!g.point||!Number.isFinite(g.point.x)||!Number.isFinite(g.point.z))return null;\n        const a=g.kind==='generator'?B.GenAnchor():g.kind==='door'?B.DoorAnchor():\n            (g.kind==='drawer'||g.kind==='hide')?Anchor.default.All().find(a=>a&&String(a.id)===g.id&&a.kind===g.nativeKind):null;\n        if(g.kind==='drawer'&&(!a||s.phase!=='search'||I._drawers[g.id]!==0||!keyPermits(g.id,s)))return null;\n        if(g.kind==='hide'&&(!a||['search','boiler'].indexOf(s.phase)<0||(I._shut||[]).indexOf(g.id)>=0))return null;\n        if(g.kind==='door'&&(!a||!B.DoorUsable()||s.found<s.need||s.need<=0))return null;\n        if(g.kind==='generator'&&(!a||!B.GenUsable()||!s.doorOpen||s.phase!=='boiler'))return null;\n        if(g.kind==='exit'&&!(s.phase==='chase'||s.generatorOn))return null;\n        if(g.kind==='flee'&&!g.escapeRoute)return null;\n        if(['drawer','hide','door','generator','exit','flee'].indexOf(g.kind)<0)return null;\n        const origin=anchorPosition(a);\n        if(a&&!origin)return null;\n        const points=[g.point];\n        if(a)points.push(...(g.kind==='door'?doorCandidates(a):candidates(a,g.kind==='generator')));\n        const live=g.kind==='exit'?{x:M.X(M.elevator[0]),z:M.Z(M.elevator[1])}:null;\n        if(live&&flat(g.point,live)>0.1)return null;\n        return{goal:g,origin:origin,points:points};\n    }\n    function originalExitHazards(s){\n        const no=reason=>({ready:false,reason:reason,hazards:[]});\n        if(!obstacleRequested||s.phase!=='chase'||!s.generatorOn)return no('not-enabled-original-finale');\n        if(!scriptAlive(obstacleDirector)&&now()>=nextObstacleLookup){nextObstacleLookup=now()+1000;obstacleDirector=component('Hunt/ChaseDirector');}\n        if(!scriptAlive(ghostClient)&&now()>=nextGhostLookup){nextGhostLookup=now()+1000;ghostClient=component('Hunt/GhostClient');}\n        const cd=obstacleDirector,gc=ghostClient,net=I._net;\n        if(!scriptAlive(cd)||!scriptAlive(gc)||!net||typeof net.LastState!=='function'||typeof net.MySid!=='function')return no('original-hazard-sources-unavailable');\n        if(typeof cd.InCut!=='function'||cd.InCut())return no('original-finale-cutscene');\n        // A live push owns CC.Move after our Update. Do not pretend a hop cancels that push.\n        if(!vineReader||typeof vineReader.Pushing!=='function'||vineReader.Pushing()!=='')return no('original-vine-push-still-owned');\n        const state=net.LastState(),me=net.MySid();\n        if(!state||state.phase!=='chase'||Number(state.round)!==s.round||!me)return no('original-hazard-snapshot-context-not-current');\n        const traps=gc._mousetraps,balloons=gc._balloons,mists=cd._mists,claws=cd._claws,vines=cd._vines;\n        if(!traps||!Array.isArray(traps._open)||!Array.isArray(traps._shut)||!balloons||!Array.isArray(balloons._balloons)||!Array.isArray(balloons._pending)||\n            !mists||!Array.isArray(mists._pillars)||!claws||!Array.isArray(claws._claws)||!vines||!Array.isArray(vines._vines)||!Array.isArray(G._blocks))return no('original-hazard-layout-not-recognized');\n        const out=[],known=new Set(),blocks=[];let failed=false,sourceItems=0;\n        function budget(a,max){if(!Array.isArray(a)||a.length>max)return false;sourceItems+=a.length;return sourceItems<=1536;}\n        function rect(id,kind,x0,z0,x1,z1){\n            if(id==null||![x0,z0,x1,z1].every(Number.isFinite)||Math.max(Math.abs(x0),Math.abs(z0),Math.abs(x1),Math.abs(z1))>2000||out.length>=768){failed=true;return;}\n            out.push({id:kind+':'+String(id),kind:kind,shape:'rect',x0:Math.min(x0,x1),z0:Math.min(z0,z1),x1:Math.max(x0,x1),z1:Math.max(z0,z1)});\n        }\n        function rawRect(v,kind){if(!v||!Array.isArray(v.rect)||v.rect.length!==4){failed=true;return;}rect(v.id,kind,...v.rect.map(Number));}\n        function circle(id,kind,x,z,radius){\n            if(id==null||![x,z,radius].every(Number.isFinite)||radius<=0||radius>8||Math.max(Math.abs(x),Math.abs(z))>2000||out.length>=768){failed=true;return;}\n            out.push({id:kind+':'+String(id),kind:kind,shape:'circle',x:x,z:z,radius:radius});\n        }\n        function trap(t,row){\n            if(!t||t.id==null){failed=true;return;}known.add('trap:'+String(t.id));\n            const held=traps._rowHeld&&traps._rowHeld[row];if(row&&Array.isArray(held)&&held.indexOf(me)>=0)return;\n            const x=Number(t.x),z=Number(t.z),w=Number(t.w==null?(row?5/3:1.6):t.w),l=Number(t.l==null?(row?1.2:1.0):t.l),yaw=Number(t.yaw==null?270:t.yaw)*Math.PI/180;\n            if(![x,z,w,l,yaw].every(Number.isFinite)||w<=0||l<=0||w>20||l>20){failed=true;return;}\n            // Original oriented touch rectangle, conservatively enclosed before body expansion.\n            const hx=Math.abs(Math.sin(yaw))*l/2+Math.abs(Math.cos(yaw))*w/2,hz=Math.abs(Math.cos(yaw))*l/2+Math.abs(Math.sin(yaw))*w/2;\n            rect(t.id,'trap',x-hx,z-hz,x+hx,z+hz);\n        }\n        function doorYaw(t){\n            if(t.yaw!=null)return Number(t.yaw);\n            const d=t.door&&typeof M.Door==='function'?M.Door(t.door):null;if(d)return Number(d.yaw);\n            let h=0;for(const ch of String(t.id))h=(h*31+ch.charCodeAt(0))%360;return h;\n        }\n        let lane=null;\n        try{\n            for(const a of [G._blocks,traps._open,traps._shut,balloons._balloons,balloons._pending,mists._pillars,claws._claws,vines._vines])if(!budget(a,768))return no('too-many-current-hazards');\n            // FloorPathGuide retains original rects from BOTH state and intervening events.\n            // ChaseBlocks._blocks is visual data (id/kind/root), and is deliberately NOT treated as a rect.\n            for(const b of G._blocks)if(b){rawRect(b,'block');blocks.push(b);known.add('block:'+String(b.id));}\n            if(state.blocks!=null){if(!budget(state.blocks,384))return no('invalid-current-blocks');for(const b of state.blocks)if(b&&!known.has('block:'+String(b.id))){rawRect(b,'block');blocks.push(b);}}\n            // Include warnings/future rise as well as visible areas: the next frame may arm them.\n            for(const p of mists._pillars)if(p)rect(p.id,'mist',Number(p.cx)-Number(p.sx)/2,Number(p.cz)-Number(p.sz)/2,Number(p.cx)+Number(p.sx)/2,Number(p.cz)+Number(p.sz)/2);\n            for(const k of claws._claws)if(k)rect(k.id,'claw',Number(k.cx)-Number(k.sx)/2,Number(k.cz)-Number(k.sz)/2,Number(k.cx)+Number(k.sx)/2,Number(k.cz)+Number(k.sz)/2);\n            for(const t of traps._shut)if(t&&t.id!=null)known.add('trap:'+String(t.id));\n            for(const t of traps._open)if(t)trap(t,String(t.line||''));\n            if(state.traplines!=null){\n                if(!budget(state.traplines,128))return no('invalid-current-traplines');\n                for(const ln of state.traplines){if(!ln)continue;const ps=ln.pieces==null?[ln]:ln.pieces;if(!budget(ps,384))return no('invalid-current-trap-pieces');\n                    for(const t of ps)if(t&&!known.has('trap:'+String(t.id)))trap(t,ln.pieces!=null&&ln.id!=null?String(ln.id):'L');}\n            }\n            if(state.mousetraps!=null){\n                if(!budget(state.mousetraps,192))return no('invalid-current-door-traps');\n                const dims=state.snapM,w=dims&&Number(dims[0])>0?Number(dims[0]):Number(traps._doorW)||1.6,l=dims&&Number(dims[1])>0?Number(dims[1]):Number(traps._doorL)||1.0;\n                for(const t of state.mousetraps)if(t&&!known.has('trap:'+String(t.id)))trap(Object.assign({},t,{w:w,l:l,yaw:doorYaw(t)}),'');\n            }\n            for(const b of balloons._balloons)if(b){\n                if(b.popped){known.add('balloon:'+String(b.id));continue;} // newer live pop beats an older snapshot\n                if(valid(b.go)&&valid(b.go.transform)){const p=point(b.go.transform);circle(b.id,'balloon',p.x,p.z,Number(b.r)>0?Number(b.r):0.8);known.add('balloon:'+String(b.id));}\n                else if(!Array.isArray(state.balloons)||!state.balloons.some(v=>v&&v.id===b.id&&v.pop==0))failed=true;\n            }\n            if(state.balloons!=null){if(!budget(state.balloons,384))return no('invalid-current-balloons');\n                for(const b of state.balloons)if(b&&b.pop==0&&!known.has('balloon:'+String(b.id)))circle(b.id,'balloon',Number(b.x),Number(b.z),Number(b.r)>0?Number(b.r):0.8);}\n            for(const p of balloons._pending)if(p&&!known.has('balloon:'+String(p.id))){\n                // A moving hand's future release position is not fixed. Refuse rather than guess it.\n                if(p.ghost!=null)return no('pending-balloon-placement-not-fixed');\n                circle(p.id,'balloon',Number(p.x),Number(p.z),0.8);\n            }\n            // Original root has the current server-clock position (and any raid stop clamp).\n            // Conservatively include its next1.5s sweep: max SDK arrival wait1.2s + first ordinary step.\n            for(const v of vines._vines)if(v&&Number(v.goneT)<0){\n                if(!valid(v.root)||!valid(v.root.transform)){failed=true;continue;}\n                const x=Number(v.root.transform.position.x),half=Number(v.half),speed=Number(v.mps),sweep=speed*1.5;\n                if(![x,half,speed,v.zS,v.zN,v.gap0,v.gap1].every(Number.isFinite)||half<=0||half>2||Math.abs(speed)>10||v.zS>v.zN||v.gap0>v.gap1){failed=true;continue;}\n                const x0=Math.min(x,x+sweep)-half-0.15,x1=Math.max(x,x+sweep)+half+0.15;\n                if(v.gap0>v.zS)rect(v.id+'S','vine',x0,v.zS,x1,v.gap0);\n                if(v.zN>v.gap1)rect(v.id+'N','vine',x0,v.gap1,x1,v.zN);\n            }\n            const crow=cd._crowPath;\n            if(!crow||!Array.isArray(crow._px)||!Array.isArray(crow._pz)||crow._px.length!==crow._pz.length||crow._px.length>192)return no('original-smoke-lane-unavailable');\n            if(crow._px.length){\n                if(crow._px.length<2||!Number.isFinite(Number(crow._half))||Number(crow._half)<=0||Number(crow._half)>8)return no('invalid-original-smoke-lane');\n                lane={points:crow._px.map((x,i)=>({x:Number(x),z:Number(crow._pz[i])})),half:Number(crow._half)};\n            }else if(state.crowPath!=null){\n                const c=state.crowPath;if(!Array.isArray(c.pts)||c.pts.length<4||c.pts.length%2||c.pts.length>384)return no('invalid-snapshot-smoke-lane');\n                lane={points:[],half:Number(c.half)>0?Number(c.half):0.5};for(let i=0;i<c.pts.length;i+=2)lane.points.push({x:Number(c.pts[i]),z:Number(c.pts[i+1])});\n            }else if(G._lane!=null)return no('smoke-lane-source-not-current');\n            if(lane){\n                if(lane.points.some(p=>!Number.isFinite(p.x)||!Number.isFinite(p.z)))return no('invalid-original-smoke-lane');\n                if(G._lane!=null&&(!Array.isArray(G._lane)||G._lane.length!==lane.points.length*2||lane.points.some((p,i)=>Math.hypot(p.x-Number(G._lane[2*i]),p.z-Number(G._lane[2*i+1]))>0.05)))return no('original-smoke-lanes-disagree');\n            }\n        }catch(e){return no('original-hazard-read-failed');}\n        if(failed||out.length>768)return no('invalid-or-excess-current-hazard-geometry');\n        return{ready:true,hazards:out,blocks:blocks,lane:lane,source:'original-live-hazard-models-and-current-snapshot'};\n    }\n    function forwardExitObstacleRoute(g,s,model){\n        const mask=String(G._doorMask||'');if(mask.length!==M.doors.length)return null;\n        const blocked=[],r=new R();\n        // A shutter closes a branch, not a trap to cross into an unrelated route.\n        // Other dynamic hazards may be skipped, but original walls/doors/pits are never invented away.\n        for(const b of model.blocks)if(b.kind==='shutter')for(let row=0;row<M.rows;row++)for(let col=0;col<M.cols;col++){\n            const x=M.X(col),z=M.Z(row),a=b.rect;if(x>=Math.min(a[0],a[2])&&x<=Math.max(a[0],a[2])&&z>=Math.min(a[1],a[3])&&z<=Math.max(a[1],a[3]))blocked.push(R.Index(col,row));\n        }\n        r.Set(0,R.FinaleMask(mask),true,blocked,true,[],[]);\n        const lane=model.lane?model.lane.points.flatMap(p=>[p.x,p.z]):null;\n        return plan(g,s,{route:r,signature:'original-finale-obstacle-route',lane:lane,laneHalf:model.lane?model.lane.half:null});\n    }\n    function exitLandingHazardClear(p,s,cc,model,strictLane){\n        const radius=Math.max(0.32,Number(cc.radius)+0.04),pad=radius+0.30;\n        if(!Number.isFinite(radius)||model.hazards.some(h=>h.shape==='circle'?Math.hypot(p.x-h.x,p.z-h.z)<=h.radius+pad:p.x>=h.x0-pad&&p.x<=h.x1+pad&&p.z>=h.z0-pad&&p.z<=h.z1+pad))return false;\n        if(model.lane&&(strictLane||['HALL','ELV'].indexOf(Grid.RoomAt(p.x,p.z))<0)){\n            let best=Infinity;const a=model.lane.points;\n            for(let i=1;i<a.length;i++){const dx=a[i].x-a[i-1].x,dz=a[i].z-a[i-1].z,ll=dx*dx+dz*dz,t=ll?Math.max(0,Math.min(1,((p.x-a[i-1].x)*dx+(p.z-a[i-1].z)*dz)/ll)):0;best=Math.min(best,Math.hypot(p.x-a[i-1].x-dx*t,p.z-a[i-1].z-dz*t));}\n            if(best+radius+0.04>model.lane.half)return false;\n        }\n        return true;\n    }\n    function exitObstacleAhead(g,s,force){\n        const empty=reason=>({needed:false,reason:reason,candidates:[]});\n        if(!obstacleRequested||typeof fridmanPlanExitObstacleHop!=='function'||!g||g.kind!=='exit'||s.phase!=='chase'||!s.generatorOn||s.inExit)return empty('not-requested-original-exit');\n        if(s.locked||s.riding||s.hideBusy||s.drawerBusy||ownedHold||!s.position||keyContext(s)!==liveContext())return empty('original-control-or-context-busy');\n        if(!force&&obstacleProposal&&obstacleProposal.context===keyContext(s)&&now()-obstacleProposal.at<250&&flat(obstacleProposal.from,s.position)<0.35)return obstacleProposal.result;\n        obstacleAudit.checks++;const model=originalExitHazards(s);let result;\n        if(!model.ready)result=empty(model.reason);\n        else{\n            const route=forwardExitObstacleRoute(g,s,model),cc=valid(character)?character.characterController:null;\n            if(!route||!valid(cc))result=empty('no-current-forward-exit-route');\n            else{\n                let factor=1;try{factor=slowReader&&typeof slowReader.Factor==='function'?Number(slowReader.Factor(I._net.MySid())):1;}catch(e){factor=1;}\n                const stamp=now(),moving=ownedMovement&&movementInput.stickMagnitude>=0.9;\n                // Preserve only a fresh, measured slow-progress witness across our own request-time StopMoving.\n                const recent=obstacleSlowProof&&obstacleSlowProof.context===keyContext(s)&&stamp-obstacleSlowProof.at<=300&&flat(obstacleSlowProof.from,s.position)<0.35;\n                if(!moving||!obstacleProgress||obstacleProgress.context!==keyContext(s)||stamp-obstacleProgress.at>3000)obstacleProgress={at:stamp,from:{x:s.position.x,z:s.position.z},context:keyContext(s)};\n                const age=stamp-obstacleProgress.at,speed=age>0?flat(obstacleProgress.from,s.position)/(age/1000):Infinity;\n                const measured=Number.isFinite(factor)&&factor>0&&factor<0.95&&moving&&age>=900&&speed<2.8;\n                if(measured)obstacleSlowProof={at:stamp,from:{x:s.position.x,z:s.position.z},context:keyContext(s),age:age,speed:speed};\n                const slow=measured||!!(recent&&factor>0&&factor<0.95),slowAge=measured?age:slow?obstacleSlowProof.age:0;\n                if(age>=900&&!measured)obstacleProgress={at:stamp,from:{x:s.position.x,z:s.position.z},context:keyContext(s)};\n                result=fridmanPlanExitObstacleHop({enabled:true,current:true,phase:s.phase,generatorOn:!!s.generatorOn,goal:g,position:s.position,path:route.points,\n                    radius:Number(cc.radius),hazards:model.hazards,lane:model.lane,slowed:slow,slowProgressMs:slowAge});\n                result.slowFactor=factor;result.measuredSpeedMetresPerSecond=measured?speed:slow?obstacleSlowProof.speed:Number.isFinite(speed)?speed:null;\n                result.originalLaneHalf=model.lane?model.lane.half:null;result.originalRouteValidated=true;\n                result.candidates=result.candidates.filter(c=>exitLandingHazardClear(c.point,s,cc,model,true)&&exitLandingHazardClear(c.aim,s,cc,model,true));\n            }\n        }\n        if(result.needed)obstacleAudit.detections++;\n        obstacleAudit.last={at:now(),needed:!!result.needed,reason:result.reason,firstHazardMetres:result.firstHazardMetres,hazardCount:result.hazardCount,candidates:result.candidates.length,\n            slowFactor:result.slowFactor,measuredSpeedMetresPerSecond:result.measuredSpeedMetresPerSecond,originalLaneHalf:result.originalLaneHalf,originalRouteValidated:!!result.originalRouteValidated};\n        obstacleProposal={at:now(),context:keyContext(s),from:{x:s.position.x,z:s.position.z},result:result};return result;\n    }\n    function teleportLanding(q,s,stages,cc,rejectTriggers){\n        if(!q||![q.x,q.z].every(Number.isFinite))return null;\n        const baseline=Number.isFinite(q.y)?q.y:s.position.y;\n        if(Math.abs(baseline-s.position.y)>0.6)return null;\n        const rawRadius=Number(cc.radius),rawHeight=Number(cc.height);\n        if(!Number.isFinite(rawRadius)||!Number.isFinite(rawHeight)||rawRadius<=0||rawHeight<=0||rawRadius>1||rawHeight>4)return null;\n        // Enlarge, never clamp a real avatar down to a smaller clearance volume.\n        const radius=Math.max(0.32,rawRadius+0.04),height=Math.max(1.6,rawHeight+0.10),hits=[];\n        let y=null;\n        // Near-foot rays cannot mistake a desk top for the floor. All five must land on this active map.\n        for(const o of [[0,0],[radius,0],[-radius,0],[0,radius],[0,-radius]]){\n            teleportAudit.groundProbes++;\n            const found=Array.from(U.Physics.RaycastAll(vec(q.x+o[0],baseline+0.35,q.z+o[1]),vec(0,-1,0),0.9,1,U.QueryTriggerInteraction.Ignore))\n                .filter(h=>h&&valid(h.collider)&&!h.collider.isTrigger&&h.point&&h.normal&&Number(h.normal.y)>=0.75&&\n                    Number.isFinite(Number(h.point.y))&&Math.abs(Number(h.point.y)-baseline)<=0.3&&stages.OnMap(h.collider)===true)\n                .sort((a,b)=>Math.abs(Number(a.point.y)-baseline)-Math.abs(Number(b.point.y)-baseline));\n            if(!found.length)return null;\n            const h=found[0];if(y===null)y=Number(h.point.y);else if(Math.abs(Number(h.point.y)-y)>0.12)return null;\n            hits.push(h.collider);\n        }\n        if((G._blocks||[]).some(b=>b&&b.kind==='fall'&&b.rect&&q.x>=b.rect[0]-radius&&q.x<=b.rect[2]+radius&&q.z>=b.rect[1]-radius&&q.z<=b.rect[3]+radius))return null;\n        teleportAudit.capsuleProbes++;\n        if(rejectTriggers&&!Number.isFinite(U.QueryTriggerInteraction.Collide))return null;\n        const occupied=Array.from(U.Physics.OverlapCapsule(vec(q.x,y+radius+0.06,q.z),vec(q.x,y+height-radius+0.06,q.z),radius,-1,rejectTriggers?U.QueryTriggerInteraction.Collide:U.QueryTriggerInteraction.Ignore));\n        for(const c of occupied){\n            if(!valid(c)||Number(c.GetInstanceID())===Number(cc.GetInstanceID()))continue;\n            if(c.transform&&typeof c.transform.IsChildOf==='function'&&c.transform.IsChildOf(character.transform))continue;\n            if(c.isTrigger){if(rejectTriggers)return null;continue;}\n            // Never silently dismiss a combined floor/wall collider merely because a foot ray also hit it.\n            const bounds=boundsOf(c),isSupport=hits.some(h=>Number(h.GetInstanceID())===Number(c.GetInstanceID()));\n            if(isSupport&&bounds&&bounds.max.y<=y+0.04)continue;\n            return null;\n        }\n        return{x:q.x,y:y+0.1,z:q.z,verifiedGroundY:y,groundChecks:5,capsuleClear:true};\n    }\n    function tryTeleport(reason,g,s){\n        function refuse(why){teleportAudit.refused++;teleportAudit.lastRefusal={at:now(),reason:why,kind:reason,goal:g?g.id:null};return{requested:false,reason:why};}\n        const finishing=reason==='exit-finish';\n        if(!teleportRequested)return refuse('rescue-teleport-not-enabled');\n        if(finishing&&!finishRequested)return refuse('exit-finish-teleport-not-enabled');\n        if(!teleportAPI||!valid(character)||typeof character.Teleport!=='function')return refuse('sdk-teleport-or-landing-probe-unavailable');\n        if(!controller.state.active||!s||!s.available||!s.known||!s.position||keyContext(s)!==liveContext())return refuse('inactive-or-stale-context');\n        if(s.locked||s.riding||s.out||s.down||s.caught||s.loading||s.unloading||s.drawerBusy||s.hideBusy||\n            Lock.MoveHeld()||F.Out()||F.Riding()||F.Caught()||F.LoadingStage()||Scenes.Unloading||I.DrawerBusy()||I.HideBusy()||ownedHold||B.Holding())return refuse('original-input-view-or-hold-busy');\n        if(['hotel','backrooms','sanitarium'].indexOf(s.stage)<0)return refuse('unsupported-stage');\n        const cc=character.characterController;\n        if(!valid(cc)||cc.isGrounded!==true)return refuse('not-grounded');\n        const requestFrame=teleportFrame();if(!Number.isFinite(requestFrame))return refuse('unity-frame-clock-unavailable');\n        const livePosition=point(character.transform);\n        if(![s.position.x,s.position.y,s.position.z].every(Number.isFinite)||flat(livePosition,s.position)>0.25||Math.abs(livePosition.y-s.position.y)>0.20)return refuse('stale-body-position');\n        if(teleportAudit.last&&teleportAudit.last.pending)return refuse('sdk-teleport-still-pending');\n        // A single monster<=3m emergency-to-finish hop has its own500ms interval. It may follow a\n        // CONFIRMED obstacle arrival; it never weakens the2.5s danger/obstacle SDK cooldown.\n        if(now()-lastTeleportAt<(finishing?500:2500)||now()<(finishing?nextFinishProbe:nextTeleportProbe))return refuse('teleport-cooldown');\n        if(finishing)nextFinishProbe=now()+500;else nextTeleportProbe=now()+750;\n        let threats=teleportThreats(s);if(!threats)return refuse('current-pursuer-position-unknown');\n        const finale=finishing?finaleThreatSnapshot(Object.assign({},s,{position:livePosition})):null;\n        if(finishing){\n            if(!finale.available||!finale.running)return refuse(finale.reason||'current-finale-threats-unavailable');\n            if(finale.nearestMetres===null||finale.nearestMetres>3)return refuse('no-current-finale-monster-within-three-metres');\n            threats=finale.positions.concat(threats.filter(t=>!finale.positions.some(p=>p.id===t.id)));\n            if(threats.length>32)return refuse('too-many-current-finale-threats');\n        }\n        const nearest=threats.length?Math.min(...threats.map(t=>flat(s.position,t))):null;\n        const distant=reason==='danger'; // Stalled fleeing also uses its actual intended approach/waypoint, never a different arbitrary drawer.\n        if(reason==='danger'&&(!(s.threat.pursued||s.threat.leaving>0)||nearest===null||nearest>5))return refuse('no-current-pursuer-within-five-metres');\n        if(['danger','stuck-escape','stuck','interaction-reposition','route-unreachable','exit-obstacle','exit-finish'].indexOf(reason)<0)return refuse('unrecognized-teleport-reason');\n        const net=I._net,stages=net&&typeof net.Stages==='function'?net.Stages():null;\n        if(!stages||typeof stages.OnMap!=='function')return refuse('active-map-floor-filter-unavailable');\n        if(net&&'_room' in net&&!net._fake&&(!net._room||net._room.IsConnected!==true))return refuse('original-network-disconnected');\n        const r=graph(s).route,list=[];let obstaclePlan=null,exitLandingModel=null,finish=null;\n        if(obstacleRequested&&g&&g.kind==='exit'&&reason!=='danger'){exitLandingModel=originalExitHazards(s);if(!exitLandingModel.ready)return refuse(exitLandingModel.reason);}\n        if(finishing){\n            if(!g||g.kind!=='exit'||g.id!=='elevator'||s.phase!=='chase'||!s.generatorOn||s.inExit||!teleportGoal(g,s))return refuse('not-current-original-finale-exit');\n            const ep={x:Number(M.X(M.elevator[0])),y:s.position.y,z:Number(M.Z(M.elevator[1]))},distance=flat(livePosition,ep);\n            if(!Number.isFinite(distance)||distance<0.8||distance>600)return refuse('no-meaningful-bounded-finish-displacement');\n            if(Grid.RoomAt(ep.x,ep.z)!=='ELV')return refuse('original-exit-is-not-the-finish-hall');\n            const route=forwardExitObstacleRoute(g,s,exitLandingModel);\n            if(!route||!route.points.length||route.points.length>192)return refuse('finish-not-on-current-original-route');\n            let routeMetres=0,previous=livePosition;for(const p of route.points){if(!p||!Number.isFinite(p.x)||!Number.isFinite(p.z))return refuse('invalid-original-finish-route');routeMetres+=flat(previous,p);previous=p;}\n            if(!Number.isFinite(routeMetres)||routeMetres>600||flat(previous,ep)>0.1)return refuse('invalid-original-finish-route');\n            const ctx=keyContext(s);if(finishBudget.context!==ctx){finishBudget.context=ctx;finishBudget.probes=0;finishBudget.requested=false;}\n            if(finishBudget.requested||finishBudget.probes>=6)return refuse('bounded-finish-context-budget-used');\n            finishBudget.probes++;\n            finish={trigger:'finale-monster-within-three-metres-of-player',triggerMetres:3,nearestMonsterMetres:finale.nearestMetres,threatSource:finale.source,\n                threatReadFrame:finale.frame,threatReadAt:finale.at,threatPositions:finale.positions,distanceToExitMetres:distance,routeMetres:routeMetres,originalExitPoint:{x:ep.x,z:ep.z},\n                originalRouteValidated:true,perContextRequestLimit:1,cooldownMilliseconds:500};\n            if(!threats.length||Math.min(...threats.map(t=>flat(ep,t)))>=8.5)list.push({point:ep,goal:g,score:1,finish:finish});\n        }\n        if(reason==='exit-obstacle'){\n            if(!obstacleRequested||!g||g.kind!=='exit'||s.phase!=='chase'||!s.generatorOn||!teleportGoal(g,s))return refuse('not-current-original-finale-exit');\n            obstaclePlan=exitObstacleAhead(g,s,true);\n            if(!obstaclePlan.needed||!obstaclePlan.candidates.length)return refuse(obstaclePlan.reason||'no-safe-forward-obstacle-hop');\n            for(const c of obstaclePlan.candidates){\n                if(threats.length&&Math.min(...threats.map(t=>flat(c.point,t)))<8.5)continue;\n                list.push({point:c.point,goal:g,aim:c.aim,score:c.advanceMetres,obstacle:{trigger:obstaclePlan.reason,advanceMetres:c.advanceMetres,remainingMetres:c.remainingMetres,geometrySkipped:c.geometrySkipped,hazardCount:obstaclePlan.hazardCount,slowFactor:obstaclePlan.slowFactor,originalLaneHalf:obstaclePlan.originalLaneHalf,originalRouteValidated:obstaclePlan.originalRouteValidated}});\n            }\n        }\n        // Observed SMART5 loop: a searched far M_d9 repeatedly led back to a camped G_d1.\n        // Prefer safe CLOSED ordinary drawers without ever reading hidden key locations/results.\n        const preferUnsearched=distant&&!keyOnly&&s.phase==='search'&&s.found<s.need;\n        if(reason==='exit-obstacle'||finishing){/* The original exit goal remains unchanged; only the local body moves. */}\n        else if(distant){\n            for(const a of Anchor.default.All().slice(0,192)){\n                if(!a||a.kind!==Anchor.ANCHOR_DRAWER||I._drawers[a.id]===undefined)continue;\n                const origin=anchorPosition(a);if(!origin)continue;\n                for(const p of candidates(a,false)){\n                    const clearance=threats.length?Math.min(...threats.map(t=>flat(p,t))):80;\n                    if(flat(p,s.position)<12||clearance<20)continue;\n                    list.push({point:p,goal:{kind:'drawer',id:String(a.id),nativeKind:a.kind,point:p,anchor:origin},unsearched:preferUnsearched&&I._drawers[a.id]===0,score:clearance+flat(p,s.position)*0.08});\n                }\n            }\n        }else{\n            const target=teleportGoal(g,s);if(!target)return refuse('current-original-goal-no-longer-usable');\n            for(const p of target.points){\n                if(flat(p,s.position)<0.8||target.origin&&flat(p,target.origin)>=1.6)continue;\n                if(threats.length&&Math.min(...threats.map(t=>flat(p,t)))<8.5)continue;\n                list.push({point:p,goal:g,score:-flat(p,g.point)});\n            }\n        }\n        list.sort((a,b)=>b.score-a.score);\n        const preferred=list.filter(c=>c.unsearched),fallback=list.filter(c=>!c.unsearched);\n        // Reserve up to four of the same twelve probe slots for a searched safe fallback.\n        // An obstructed unsearched drawer must never suppress a valid emergency escape.\n        const groups=preferred.length?[{items:preferred,limit:fallback.length?8:12},{items:fallback,limit:12}]:[{items:fallback,limit:12}];\n        const tested=[];let selected=null;\n        for(const group of groups){\n            const groupStart=tested.length;\n            for(const c of group.items){\n                const p=c.point,cell=R.CellAt(p.x,p.z);\n                if(cell<0||!r.Walkable(cell)||!r.Sees(R.LaneX(cell),R.LaneZ(cell),p.x,p.z,0.15)||tested.some(p0=>flat(p0,p)<0.3))continue;\n                if(exitLandingModel&&!exitLandingHazardClear(p,s,cc,exitLandingModel,reason==='exit-obstacle'))continue;\n                tested.push(p);const safe=teleportLanding(p,s,stages,cc,reason==='exit-obstacle'||!!exitLandingModel);\n                if(safe){selected={point:safe,goal:c.goal,obstacle:c.obstacle,finish:c.finish,aim:c.aim};break;}\n                if(tested.length>=12||tested.length-groupStart>=group.limit)break;\n            }\n            if(selected||tested.length>=12)break;\n        }\n        if(!selected)return refuse('no-grounded-clear-distant-drawer-or-goal-point');\n        if(liveContext()!==keyContext(s))return refuse('context-changed-during-landing-check');\n        releaseHold();stopMove();\n        if(exitCollision&&(exitCollision.status().ownedPairs||exitCollision.status().cleanupPending))return refuse('exit-collision-restoration-not-confirmed');\n        const dest=selected.point,goal=selected.goal,aim=selected.aim||goal.facingPoint||goal.anchor||dest;\n        const yaw=Math.atan2(aim.x-dest.x,aim.z-dest.z)*180/Math.PI;\n        const a=teleportAudit.last={id:teleportAudit.requests+1,at:now(),requestFrame:requestFrame,reason:reason,pending:true,state:'pending',context:keyContext(s),character:s.character,\n            from:{x:s.position.x,y:s.position.y,z:s.position.z},to:{x:dest.x,y:dest.y,z:dest.z},goal:{id:goal.id,kind:goal.kind},\n            nearestThreatBefore:nearest,nearestThreatAtDestination:threats.length?Math.min(...threats.map(t=>flat(dest,t))):null,\n            groundChecks:dest.groundChecks,capsuleClear:dest.capsuleClear,unsearchedDrawerAtRequest:goal.kind==='drawer'&&I._drawers[goal.id]===0,\n            selectionPolicy:finishing?'monster-within-three-metres-to-original-exit':reason==='exit-obstacle'?'forward-exit-obstacle-hop':preferUnsearched?'prefer-unsearched-safe-drawer':'safe-current-goal-or-drawer',obstacle:selected.obstacle||null,finish:selected.finish||null,serverAcknowledgement:false};\n        if(finishing)finishBudget.requested=true;\n        teleportAudit.requests++;lastTeleportAt=now();movementAudit=null;pathCache=null;routeCache=null;jumpDrive=null;obstacleProposal=null;obstacleProgress=null;obstacleSlowProof=null;nextJumpProbe=now()+1300;\n        try{character.Teleport(vec(dest.x,dest.y,dest.z),U.Quaternion.Euler(0,yaw,0));}\n        catch(e){a.pending=false;a.state='failed';a.reason='sdk-teleport-threw';teleportAudit.failed++;throw e;}\n        return{requested:true,id:a.id,at:a.at,from:a.from,to:a.to,goal:goal,reason:reason,obstacle:a.obstacle,finish:a.finish,localArrivalStillRequired:true};\n    }\n    const deps={now:now,snapshot:snapshot,goal:target,navigate:navigate,nearTarget:nearTarget,canUse:canUse,reapproach:reapproach,escapeGoal:escapeGoal,recoverNavigation:recoverNavigation,tryJump:tryJump,tryTeleport:tryTeleport,exitObstacleAhead:exitObstacleAhead,safeToHide:safeToHide,offeredHide:offeredHide,leaveHide:leaveHide,\n        press:press,cancelDrawer:cancelDrawer,holdDown:holdDown,releaseHold:releaseHold,stopMove:stopMove,resetRoute:function(){pathCache=null;},\n        faceStep:function(g,s){\n            if(!g.anchor||s.locked||s.riding||s.drawerBusy||s.hideBusy)return;const aim=g.facingPoint||g.anchor,dx=aim.x-s.position.x,dz=aim.z-s.position.z;\n            const n=Math.hypot(dx,dz);if(n<0.01)return;\n            const r=graph(s).route;\n            if(r.Sees(s.position.x,s.position.z,s.position.x+dx/n*0.08,s.position.z+dz/n*0.08,0.08)&&\n                (nearTarget(g,s)||physicalClear(s.position,dx,dz,0.10))){interactionAudit.facingPulses++;move(dx,dz,0.35);}\n        }};\n    threatObserver=fridmanObserveThreatLifecycle(N,{now:now,context:liveContext,\n        active:()=>scriptAlive(N)&&N.enabled&&F.Known()&&!F.Out()&&!F.Riding()&&!F.Caught()&&!F.LoadingStage()&&!Scenes.Unloading&&\n            !(I._net&&D.DownOf(I._net.MySid())>0)&&['search','boiler'].indexOf(String(F.Phase()))>=0,\n        mySid:()=>I._net?I._net.MySid():null,\n        stateOf:id=>{const gc=scriptAlive(N._ghosts)?N._ghosts:ghostClient;return scriptAlive(gc)&&typeof gc.StateOf==='function'?Number(gc.StateOf(id)):-1;}});\n    const controller=fridmanCreateObjectiveController(deps,config||{});\n    function status(){const s=controller.status();s.owner='fridman-objective-bot-v1';s.watchdogTicks=watchdogTicks;s.lastCommand=lastCommand;\n        s.disposed=disposed;s.movementAudit=movementAudit;s.movementInput=Object.assign({},movementInput);s.navigation=navInfo;\n        s.threatObserver=threatObserver?threatObserver.status():null;s.interactionAudit=interactionAudit;s.navigationRecovery=recoveryAudit;\n        s.hiding={busy:!!I.HideBusy(),owned:!!ownedHide,ageMs:ownedHideAt?now()-ownedHideAt:0,settled:!!(I._hide&&I._hide.Settled()),anchor:I._hide&&I._hide._anchor?String(I._hide._anchor.id):null,entryAudit:hideEntryAudit};\n        s.keyFilter=keyLocator?keyLocator.status():{onlyKeys:keyOnly,ready:!keyOnly,reason:keyOnly?'tp-key-component-unavailable':'ordinary-drawer-search'};\n        s.keyTransport=keyTransport?keyTransport.status():null;s.exitCollision=exitCollision?exitCollision.status():{requested:exitPassRequested,supported:!!collisionAPI,active:false,ownedPairs:0,reason:exitPassRequested?'collision-api-unavailable':'disabled'};\n        s.autoMode=automatic.status();s.drawerBusy=!!I.DrawerBusy();s.jumpControl={requests:jumpAudit.requests,airborneObserved:jumpAudit.airborneObserved,landingsObserved:jumpAudit.landingsObserved,last:jumpAudit.last};\n        s.teleportControl={requested:teleportRequested,supported:teleportAPI,pending:!!(teleportAudit.last&&teleportAudit.last.pending),cooldownRemainingMs:Math.max(0,2500-(now()-lastTeleportAt)),audit:teleportAudit};\n        s.exitObstacleControl={requested:obstacleRequested,supported:obstacleRequested&&typeof fridmanPlanExitObstacleHop==='function',maxHopMetres:14,maxHopsPerRun:12,\n            originalFinaleNearestMetres:s.phase==='chase'&&scriptAlive(obstacleDirector)&&Number.isFinite(Number(obstacleDirector._dist))?Number(obstacleDirector._dist):null,audit:obstacleAudit};\n        s.finaleThreat=controller.state.lastSnapshot?controller.state.lastSnapshot.finaleThreat:null;\n        s.exitFinishControl={requested:finishRequested,supported:finishRequested&&teleportAPI,triggerMetres:3,triggerIsMonsterToPlayer:true,minDisplacementMetres:0.8,cooldownMs:500,\n            maxRequestsPerContext:1,maxProbesPerContext:6,currentContextProbes:finishBudget.context===liveContext()?finishBudget.probes:0,usedInCurrentContext:finishBudget.context===liveContext()&&finishBudget.requested};\n        const dn=I._drawer&&I._drawer._net;\n        s.originalInteraction={drawerState:I._drawer?Number(I._drawer._state):null,drawerCameraOn:I._drawer&&I._drawer._cam&&typeof I._drawer._cam.IsOn==='function'?!!I._drawer._cam.IsOn():null,\n            drawerNetPresent:!!dn,networkConnected:dn&&'_room' in dn?!!(dn._fake||dn._room&&dn._room.IsConnected):null};\n        s.generatorControl={owned:!!ownedHold,finger:I._finger===true,holding:!!B.Holding(),continuousMs:ownedHold?now()-ownedHold.at:0,audit:Object.assign({},holdAudit)};s.cleanupPending=!!(ownedHold||ownedMovement||(teleportAudit.last&&teleportAudit.last.pending)||(exitCollision&&exitCollision.status().cleanupPending));s.cleanupFailure=cleanupFailure;return s;}\n    function publish(force){\n        const s=status();if(!force&&now()<nextMail&&s.eventSequence===lastMailSequence)return;\n        s.events=s.events.slice(-16);if(valid(mailbox))mailbox.text=JSON.stringify(s);\n        lastMailSequence=s.eventSequence;nextMail=now()+250;\n    }\n    function cleanupOutstanding(){\n        if(controller.state.active||!(ownedHold||ownedMovement||(exitCollision&&exitCollision.status().cleanupPending))||cleanupRetries>=3)return;\n        cleanupRetries++;try{try{releaseHold();}finally{stopMove();}cleanupFailure=null;}\n        catch(e){cleanupFailure=String(e).slice(0,300);}\n    }\n    function finishDispose(){\n        if(disposeRequested)auditTeleport(null);\n        if(!disposeRequested||ownedHold||ownedMovement||(teleportAudit.last&&teleportAudit.last.pending)||(exitCollision&&exitCollision.status().cleanupPending))return false;\n        if(keyLocator)keyLocator.dispose();if(threatObserver)threatObserver.dispose();\n        disposed=true;clearInterval(timer);publish(true);\n        // Only the uniquely named, captured mailbox created for this controller is destroyed.\n        if(valid(mailboxGO))U.Object.Destroy(mailboxGO);return true;\n    }\n    const timer=setInterval(function(){\n        if(disposed)return;watchdogTicks++;\n        try{\n            controller.heartbeat();cleanupOutstanding();\n            if(!disposeRequested&&now()-controller.state.lease>10000&&!controller.state.active){disposeRequested=true;controller.dispose();}\n            publish(false);finishDispose();\n        }catch(e){controller.stop('watchdog-error',false);cleanupFailure=String(e).slice(0,300);}\n    },200);\n    const api={owner:'fridman-objective-bot-v1',\n        Tick:function(host){\n            if(disposed||disposeRequested)return;\n            movementInput.ticks++;movementInput.lastFrame=Number.isFinite(host.frame)?host.frame:null;\n            const h={focused:host.focused===true,sandbox:!!host.sandbox};\n            if(host.autoSuppressed&&automatic.status().enabled){automatic.command('stop',now());rememberAutomatic();}\n            if(host.command&&host.commandId>lastCommand){lastCommand=host.commandId;\n                automatic.command(host.command,now());rememberAutomatic();\n                if(host.command==='start'){\n                    if(!controller.state.active&&(ownedHold||ownedMovement||(teleportAudit.last&&teleportAudit.last.pending)||(exitCollision&&exitCollision.status().cleanupPending))){cleanupOutstanding();if(ownedHold||ownedMovement||(teleportAudit.last&&teleportAudit.last.pending)||(exitCollision&&exitCollision.status().cleanupPending))h.stop='owned-control-cleanup-pending';}\n                    if(!h.stop){h.start=true;h.source=host.source||'user';}\n                }else if(host.command==='stop')h.stop=host.reason||'user-stop';}\n            keyRequestEnabled=!!(controller.state.active&&h.focused&&!h.sandbox&&!h.stop);\n            controller.tick(h);cleanupOutstanding();\n            const decision=automatic.step(status(),{focused:h.focused,sandbox:h.sandbox,watchdogReady:host.autoReady===true},now());\n            if(decision&&decision.start){controller.tick({focused:h.focused,sandbox:h.sandbox,start:true,source:decision.source});cleanupOutstanding();}\n            rememberAutomatic();publish(false);\n        },\n        Stop:function(reason){keyRequestEnabled=false;automatic.command('stop',now());rememberAutomatic();controller.stop(reason||'host-stop',false);cleanupOutstanding();publish(true);},\n        Dispose:function(){if(disposed)return true;keyRequestEnabled=false;disposeRequested=true;controller.dispose();cleanupOutstanding();return finishDispose();},\n        Status:status};\n    controller.tick({focused:false,sandbox:false});publish(true);return api;\n}\n\nglobalThis[\"__fridmanObjectiveBotV1\"]=fridmanCreateGameBot(__MAILBOX_JSON__,{keyOnly:false,exitPass:true,autoMode:true,teleportRescue:true,exitObstacleTeleport:true,exitFinishTeleport:true,maxRunMs:720000,interactionMs:12000,holdMaxMs:9000,lockMaxMs:25000,drawerAttempts:6,drawerPressGapMs:450,generatorAttempts:4,hideMaxMs:6000,stationaryMaxMs:7000});";
            const bt=state.objectiveBot={phase:'boot',roots:[],scanIndex:0,started:0,commandSequence:0,
                command:null,lastEvent:0,latest:null,error:null,autoSuppressed:false,watchdogVerified:false,nextTick:0,nextRead:0,nextReport:0,
                contextGeneration:0,contextRetirements:0,rebinding:false,nextContextWaitLog:0,
                validation:{phase:BOT_LIVE_TEST?'waiting':'disabled',attempted:false,started:0,ended:0}};
            function botPin(o){if(o)bt.roots.push(newHandle(o.handle,1));return o;}
            function botFreeHandles(){bt.roots.splice(0).forEach(function(h){freeHandle(h);});}
            function botPaint(){
                if(!bt.statusText)return;
                const s=bt.latest,active=!!(s&&s.active);
                const a=s&&s.autoMode,auto=a&&a.supported?(a.enabled?'AUTO ON':'AUTO OFF'):'';
                const detail=s?(s.hiding&&s.hiding.busy&&s.hiding.owned?'HIDE '+Math.max(0,6-(s.hiding.ageMs||0)/1000).toFixed(1)+'s | '+s.reason:
                    (a&&a.enabled&&!active?a.reason:s.reason)+(active&&s.mobility&&s.mobility.idleMs>1500?' | still '+(s.mobility.idleMs/1000).toFixed(1)+'s':'')):'';
                const caption=bt.error?'BOT ERROR':s?'BOT '+(active?s.mode:(auto||s.mode))+' | KEYS '+s.keys.found+'/'+s.keys.need+'\n'+detail:'BOT '+bt.phase.toUpperCase()+(BOT_AUTO_MODE?' | AUTO waiting':' | manual START only');
                if(bt.caption!==caption){bt.caption=caption;call(M.text,bt.statusText,[str(caption.slice(0,180))],'void');}
                if(bt.startCaption!==(active?'BOT RUNNING':'BOT START')){
                    bt.startCaption=active?'BOT RUNNING':'BOT START';call(M.text,bt.startText,[str(bt.startCaption)],'void');
                    call(M.color,bt.startImage,[active?color(0.06,0.40,0.26,0.97):color(0.10,0.25,0.36,0.97)],'void');
                }
            }
            function botBuild(){
                function make(name,caption,x){
                    const item=create(name,root);layout(item.rect,x,-460,245,76);
                    const image=add(item.go,C.Image);call(M.color,image,[color(0.34,0.12,0.16,0.97)],'void');call(M.raycast,image,[bool(true)],'void');
                    const button=add(item.go,C.Button),text=label(item.go,name+' label',caption,27);
                    call(M.size,call(M.componentTransform,text),[vec(245,76)],'void');return{go:item.go,rect:item.rect,button:button,text:text,image:image};
                }
                bt.startUI=make('Objective bot START','BOT START',28);bt.stopUI=make('Objective bot STOP','BOT STOP',285);
                bt.startButton=bt.startUI.button;bt.stopButton=bt.stopUI.button;bt.startText=bt.startUI.text;bt.startImage=bt.startUI.image;
                bt.statusText=label(root,'Objective bot status',BOT_AUTO_MODE?'BOT AUTO preparing':'BOT preparing | manual START only',22);
                layout(call(M.componentTransform,bt.statusText),28,-545,920,90);bt.verifyAt=call(M.frame,null,[],'int')+3;botPaint();
            }
            function botEval(body,label){
                if(!bt.context||!call(M.dmContextAlive,bt.context,[],'bool')){const e=new Error('Objective script context no longer alive');e.objectiveContextRetired=!!bt.context;throw e;}
                const code='(function(){try{'+body+'}catch(e){var U=require("UnityEngine"),UI=require("UnityEngine.UI"),go=U.GameObject.Find('+JSON.stringify(bt.mailboxName)+');var t=go?go.GetComponent($typeof(UI.Text)):null;if(t)t.text=JSON.stringify({owner:"fridman-objective-bot-v1",error:String(e&&e.stack||e).slice(0,1200)});}})();';
                call(M.dmEval,bt.environment,[str(code),str(label||'FridMan.ObjectiveBot.Tick')],'void');
            }
            function botRetireIdleContext(now){
                // Rebind ONLY a source-proven retired context whose last owned controller is idle and
                // carries no input/collision/view lease at an out/loading boundary, or has PROVEN never
                // owned any control since install (e.g. a refused unsupported raid). Never recover
                // an arbitrary controller fault, or abandon a possibly owned generator/exit journal.
                const s=bt.latest,g=s&&s.guards,m=s&&s.movementInput,h=s&&s.generatorControl,x=s&&s.exitCollision,t=s&&s.teleportControl;
                const neverOwned=s&&s.run===0&&m&&m.sdkCalls===0&&h&&h.audit&&h.audit.downs===0&&
                    x&&x.audit&&x.audit.enabledPairs===0&&s.interactionAudit&&s.interactionAudit.accepted===0&&
                    s.jumpControl&&s.jumpControl.requests===0&&t&&t.audit&&t.audit.requests===0;
                const clean=bt.phase==='ready'&&s&&s.owner==='fridman-objective-bot-v1'&&s.active===false&&
                    s.cleanupPending===false&&!s.cleanupError&&!s.cleanupFailure&&s.drawerBusy===false&&
                    m&&m.stickMagnitude===0&&h&&h.owned===false&&h.holding===false&&
                    x&&x.ownedPairs===0&&!x.cleanupPending&&t&&t.pending===false&&s.hiding&&s.hiding.owned===false&&
                    g&&(g.out===true||g.loading===true||g.unloading===true||neverOwned);
                if(!clean||!bt.context||call(M.dmContextAlive,bt.context,[],'bool'))return false;
                if(s.autoMode&&s.autoMode.supported&&s.autoMode.enabled===false)bt.autoSuppressed=true;
                log('BOT_CONTEXT_RETIRED '+JSON.stringify({generation:bt.contextGeneration,round:s.round,phase:s.phase,
                    cleanOwnedControls:true,neverOwnedControls:!!neverOwned,autoSuppressed:bt.autoSuppressed,cancelledPendingCommand:bt.command?bt.command.kind:null}));
                if(bt.mailboxGO&&optExists(bt.mailboxGO))call(M.destroy,null,[bt.mailboxGO],'void');
                botFreeHandles();bt.array=null;bt.count=0;bt.scanIndex=0;bt.context=null;bt.environment=null;
                bt.mailboxGO=null;bt.mailbox=null;bt.mailboxName=null;bt.latest=null;bt.command=null;
                bt.watchdogVerified=false;bt.lastEvent=0;bt.nextTick=0;bt.nextRead=0;bt.nextReport=0;
                bt.contextRetirements++;bt.rebinding=true;bt.phase='waiting';bt.after=now+500;bt.deadline=now+15000;botPaint();return true;
            }
            function botRetryContextLookup(now){
                if(!BOT_AUTO_MODE&&!bt.rebinding)return false;
                // Bounded read-only scan rounds, no eval or gameplay while the world has no live exact
                // HuntInteract. No app restart, no arbitrary JS environment, no replayed START.
                botFreeHandles();bt.array=null;bt.count=0;bt.scanIndex=0;bt.phase='waiting';bt.after=now+2000;bt.deadline=now+15000;
                if(now>=bt.nextContextWaitLog){bt.nextContextWaitLog=now+12000;log('BOT_CONTEXT_WAITING '+JSON.stringify({generation:bt.contextGeneration,reason:'no-live-exact-HuntInteract',autoSuppressed:bt.autoSuppressed}));}
                botPaint();return true;
            }
            function botHandleError(e,now){
                try{if(e.objectiveContextRetired&&botRetireIdleContext(now))return;}
                catch(cleanupError){e=cleanupError;}
                botFault(e);
            }
            function botFault(e){
                if(bt.phase==='error')return;
                bt.error=String(e&&e.stack||e);bt.phase='error';bt.command=null;
                try{botEval('var a=globalThis['+JSON.stringify(BOT_GAME_KEY)+'];if(a&&a.owner==="fridman-objective-bot-v1")a.Stop("native-host-error");','FridMan.ObjectiveBot.SafeStop');}catch(_){}
                log('BOT_ERROR '+bt.error);botPaint();
            }
            function botRead(now){
                if(!bt.mailbox||!optExists(bt.mailbox))throw new Error('Objective bot mailbox disappeared');
                const raw=mpString(call(M.textRead,bt.mailbox),64000);if(!raw)return false;
                const s=JSON.parse(raw);if(s.owner!=='fridman-objective-bot-v1')throw new Error('Objective bot mailbox ownership mismatch');
                if(s.error)throw new Error('Game controller: '+s.error);
                if(s.disposed)throw new Error('Objective bot watchdog disposed its inactive host');
                bt.latest=s;
                if(bt.command&&Number(s.lastCommand)>=bt.command.id)bt.command=null;
                if(!bt.watchdogVerified&&s.watchdogTicks>=2){bt.watchdogVerified=true;log('BOT_WATCHDOG_VERIFIED '+JSON.stringify({ticks:s.watchdogTicks,boundedValidationArmed:BOT_LIVE_TEST}));}
                const events=s.events||[];
                if(events.length&&events[0].seq>bt.lastEvent+1)log('BOT_EVENT_GAP '+JSON.stringify({after:bt.lastEvent,first:events[0].seq}));
                for(const ev of events)if(ev.seq>bt.lastEvent){bt.lastEvent=ev.seq;log('BOT_EVENT '+JSON.stringify(Object.assign({},ev,{contextGeneration:bt.contextGeneration})));}
                if(now>=bt.nextReport){bt.nextReport=now+(s.active?2500:12000);log('BOT_STATUS '+JSON.stringify({contextGeneration:bt.contextGeneration,active:s.active,mode:s.mode,reason:s.reason,run:s.run,runContext:s.runContext,round:s.round,stage:s.stage,keys:s.keys,goal:s.goal,position:s.position,
                    phase:s.phase,doorOpen:s.doorOpen,generatorOn:s.generatorOn,stats:s.stats,mobility:s.mobility,threatObserver:s.threatObserver,interactionAudit:s.interactionAudit,originalInteraction:s.originalInteraction,teleportControl:s.teleportControl,exitObstacleControl:s.exitObstacleControl,exitFinishControl:s.exitFinishControl,finaleThreat:s.finaleThreat,navigationRecovery:s.navigationRecovery,autoMode:s.autoMode,jumpControl:s.jumpControl,guards:s.guards,threat:s.threat,survival:s.survival,hiding:s.hiding,generatorControl:s.generatorControl,movementAudit:s.movementAudit,movementInput:s.movementInput,navigation:s.navigation,keyFilter:s.keyFilter,keyTransport:s.keyTransport,exitCollision:s.exitCollision,cleanupError:s.cleanupError,cleanupPending:s.cleanupPending}));}
                bt.nextRead=now+150;botPaint();return true;
            }
            function botSendTick(now){
                if(bt.phase!=='ready')return;
                const host={focused:call(M.focused,null,[],'bool'),sandbox:!!mp.owned||!!(mp.phase==='scanning'&&mp.enterAfterScan),autoReady:bt.watchdogVerified,autoSuppressed:bt.autoSuppressed,frame:call(M.frame,null,[],'int')};
                if(bt.command){host.command=bt.command.kind;host.commandId=bt.command.id;host.source=bt.command.source;host.reason=bt.command.reason;}
                botEval('var a=globalThis['+JSON.stringify(BOT_GAME_KEY)+'];if(!a||a.owner!=="fridman-objective-bot-v1")throw new Error("Owned objective controller unavailable");a.Tick('+JSON.stringify(host)+');');
                // SDK Move is frame input, not a persistent held stick. Feed it on EVERY Unity Update.
                // The previous 50 ms throttle left input gaps; do not alter character speeds or bypass physics.
                bt.nextTick=now;
            }
            function botAction(kind,source){
                if(kind!=='start'&&kind!=='stop')return;
                if(kind==='stop')bt.autoSuppressed=true;
                if(source==='game-input'||source==='local-monster-selected'){
                    if(bt.validation.phase==='waiting'||bt.validation.phase==='running'){bt.validation.phase='cancelled-by-user';log('BOT_VALIDATION_YIELDED_TO_USER');}
                }
                if(kind==='stop'&&bt.phase==='error'&&bt.context){
                    try{botEval('var a=globalThis['+JSON.stringify(BOT_GAME_KEY)+'];if(a&&a.owner==="fridman-objective-bot-v1")a.Stop("user-stop-after-host-error");','FridMan.ObjectiveBot.SafeStop');log('BOT_SAFE_STOP_AFTER_ERROR');}catch(e){log('BOT_STOP_WATCHDOG_FALLBACK '+String(e));}return;
                }
                if(bt.phase!=='ready'||(kind==='start'&&!bt.watchdogVerified)){
                    log('BOT_ACTION_REFUSED '+JSON.stringify({action:kind,reason:bt.error?'controller-error':'controller-or-watchdog-not-ready'}));return;
                }
                if(kind==='start')bt.autoSuppressed=false;
                bt.command={kind:kind,id:++bt.commandSequence,source:source||'user',reason:source==='local-monster-selected'?'local-monster-selected':'user-stop'};
                log('BOT_ACTION '+JSON.stringify({action:kind,source:source||'user',commandId:bt.command.id}));
                try{botSendTick(Date.now());}catch(e){botHandleError(e,Date.now());}
            }
            function botValidationTick(now){
                const v=bt.validation;if(!BOT_LIVE_TEST||v.phase==='disabled'||v.phase==='finished'||v.phase==='cancelled-by-user')return;
                if(v.phase==='waiting'){
                    if(now-bt.started>45000){v.phase='finished';log('BOT_VALIDATION_NOT_READY '+JSON.stringify(bt.latest?bt.latest.guards:{}));return;}
                    if(now-bt.started<2200||bt.phase!=='ready'||!bt.watchdogVerified||!bt.latest||!bt.latest.ready||mp.owned||!call(M.focused,null,[],'bool'))return;
                    v.phase='running';v.attempted=true;v.started=now;v.before=bt.latest.position;v.initialRun=bt.latest.run;v.deadline=now+240000;
                    log('BOT_VALIDATION_START '+JSON.stringify({source:'bounded-live-validation',maxMilliseconds:240000,before:v.before,phase:bt.latest.phase,keys:bt.latest.keys}));
                    botAction('start','bounded-live-validation');return;
                }
                if(v.phase==='running'){
                    if(bt.latest&&bt.latest.run>v.initialRun&&!bt.latest.active){v.phase='finished';v.ended=now;
                        log('BOT_VALIDATION_END '+JSON.stringify({reason:bt.latest.reason,mode:bt.latest.mode,stats:bt.latest.stats,position:bt.latest.position,movementAudit:bt.latest.movementAudit,physicalTapSynthesized:false}));return;}
                    if(now>v.deadline){botAction('stop','bounded-live-validation-timeout');v.phase='finished';v.ended=now;log('BOT_VALIDATION_TIMEOUT');}
                    else if(now-v.started>5000&&bt.latest&&bt.latest.run===v.initialRun){v.phase='finished';log('BOT_VALIDATION_START_REFUSED '+JSON.stringify({reason:bt.latest.reason,guards:bt.latest.guards}));}
                }
            }
            function objectiveBotTick(now){
                try{
                    if(bt.verifyAt&&call(M.frame,null,[],'int')>=bt.verifyAt){
                        bt.verifyAt=0;const checks=[bt.startUI,bt.stopUI].map(function(b){return renderCheck(b.text,b.go,b.rect);});
                        log('BOT_BUTTON_RENDER_CHECK '+JSON.stringify({start:checks[0],stop:checks[1],bothOK:checks.every(renderOK),physicalTapVerified:false}));
                        if(!checks.every(renderOK))throw new Error('Objective bot buttons failed Unity geometry/culling check');
                    }
                    if(bt.phase==='error'||bt.phase==='disposed')return;
                    if(bt.phase==='boot'){
                        bt.started=now;bt.deadline=now+15000;bt.after=now+800;bt.phase='waiting';botPaint();return;
                    }
                    if(bt.phase==='waiting'){
                        if(now<bt.after)return;
                        bt.array=botPin(call(M.findByType,null,[C.MonComponent.type.object,int(0)]));
                        bt.count=bt.array?call(M.arrayLength,bt.array,[],'int'):0;if(bt.count>1000)throw new Error('Oversized objective component list');
                        bt.phase='scanning';return;
                    }
                    if(bt.phase==='scanning'){
                        for(let n=0;n<8&&bt.scanIndex<bt.count;n++){
                            const c=optArrayElement(bt.array,bt.scanIndex++);if(!c||!optExists(c)||!call(M.enabled,c,[],'bool'))continue;
                            const inst=dmObjectField(c,C.MonComponent,'script');if(!inst||mpString(call(M.monScriptName,inst),256)!=='HuntInteract')continue;
                            const asset=call(M.monScriptAsset,inst),path=asset?mpString(dmObjectField(asset,C.MonAsset,'assetPath'),768):'';
                            if(path!=='Assets/Project/Scripts/Player/HuntInteract.ts')throw new Error('Wrong objective module path');
                            const ctx=dmObjectField(c,C.MonComponent,'_context');if(!ctx||!call(M.dmContextAlive,ctx,[],'bool'))continue;
                            bt.context=botPin(ctx);bt.environment=botPin(call(M.dmEnvironment,ctx));if(!bt.environment)throw new Error('Objective environment absent');bt.contextGeneration++;
                            bt.mailboxName='FridMan.ObjectiveBot.Mail.'+Process.id+'.'+now;
                            if(call(M.find,null,[str(bt.mailboxName)]))throw new Error('Unique objective mailbox name collision');
                            bt.mailboxGO=botPin(C.GameObject.alloc());call(M.ctor,bt.mailboxGO,[str(bt.mailboxName)],'void');
                            bt.mailbox=botPin(call(M.add,bt.mailboxGO,[C.Text.type.object]));call(M.behaviourEnabled,bt.mailbox,[bool(false)],'void');call(M.raycast,bt.mailbox,[bool(false)],'void');
                            call(M.persistent,null,[bt.mailboxGO],'void');
                            const code=BOT_BOOTSTRAP_SOURCE.replace('__MAILBOX_JSON__',JSON.stringify(bt.mailboxName)).replace('__GLOBAL_KEY_JSON__',JSON.stringify(BOT_GAME_KEY));
                            botEval(code,'FridMan.ObjectiveBot.Install');bt.phase='readback';bt.readAt=now+100;return;
                        }
                        if(bt.scanIndex>=bt.count){if(botRetryContextLookup(now))return;throw new Error('No enabled exact HuntInteract component');}
                    }
                    if(bt.phase==='readback'&&now>=bt.readAt&&botRead(now)){
                        bt.phase='ready';bt.rebinding=false;log('BOT_INSTALLED '+JSON.stringify({contextGeneration:bt.contextGeneration,manualStart:!BOT_LIVE_TEST&&!BOT_AUTO_MODE,continuousAutoMode:BOT_AUTO_MODE,keyDrawersOnly:BOT_KEY_ONLY,keySource:BOT_KEY_ONLY?'permitted TP KEY':'reachable unsearched drawers',exitObstaclePassRequested:true,rescueTeleportRequested:BOT_RESCUE_TELEPORT,exitObstacleTeleportRequested:BOT_EXIT_OBSTACLE_TELEPORT,exitFinishTeleportRequested:BOT_EXIT_FINISH_TELEPORT,exitFinishTriggerMetres:3,exitFinishTrigger:'monster-to-player',rescueTriggerMetres:5,boundedValidationArmed:BOT_LIVE_TEST,inputCadence:'every-Unity-Update',ownedHideBudgetMs:6000,maxStationaryMs:7000,noticeLifecycleObserver:true,phase:bt.latest.phase,stage:bt.latest.stage,keys:bt.latest.keys,gameplayTested:false}));botPaint();
                    }
                    if(bt.phase==='ready'){
                        if(now>=bt.nextTick)botSendTick(now);
                        if(now>=bt.nextRead)botRead(now);
                        botValidationTick(now);
                    }else if(now>bt.deadline)throw new Error('Bounded objective context lookup timed out');
                }catch(e){botHandleError(e,now);}
            }
            function objectiveBotDispose(){
                try{
                    if(bt.context&&bt.environment&&call(M.dmContextAlive,bt.context,[],'bool'))botEval('var a=globalThis['+JSON.stringify(BOT_GAME_KEY)+'];if(a&&a.owner==="fridman-objective-bot-v1")a.Dispose();','FridMan.ObjectiveBot.Dispose');
                }catch(e){log('BOT_DISPOSE_WATCHDOG_FALLBACK '+String(e));}
                if(bt.mailboxGO&&optExists(bt.mailboxGO))call(M.destroy,null,[bt.mailboxGO],'void');
                botFreeHandles();bt.phase='disposed';
            }

            let root = null, canvas = null, button = null, buttonGO = null, buttonRect = null;
            let buttonText = null, buttonImage = null, counterGO = null, counterRect = null, counterText = null;
            let limitButton = null, limitGO = null, limitRect = null, limitText = null, limitImage = null;
            let optButton = null, optGO = null, optRect = null, optText = null, optImage = null;
            let font = null, pendingActions = [], busy = false;
            let lastFrame = null, lastTime = null, nextSample = 0, verifyAt = 0, nextLimitCheck = 0;
            let originalSettings = null, settingsTouched = false, sampleLogBudget = 3;
            let driftWindow = 0, driftAttempts = 0;
            let testPhase = 0, testDeadline = 0, testSamplesStart = 0, testFirstTarget = null;
            let testOptOwned=false,testOptOriginalWanted=false,testOptReadyAt=0,testOptOnStats=null;
            const testResults = [];
            let testStepIndex = 0;
            const SELF_TEST_SOURCE = 'shared-handler-self-test';
            function add(go, c) { return keep(call(M.add, go, [c.type.object])); }
            function create(name, parent) {
                const go = keep(C.GameObject.alloc());
                call(M.ctor, go, [str(name)], 'void');
                const rect = add(go, C.Rect);
                if (parent) call(M.parent, rect, [call(M.transform, parent), bool(false)], 'void');
                return { go: go, rect: rect };
            }
            function layout(rect, x, y, width, height) {
                call(M.anchorMin, rect, [vec(0, 1)], 'void');
                call(M.anchorMax, rect, [vec(0, 1)], 'void');
                call(M.pivot, rect, [vec(0, 1)], 'void');
                call(M.position, rect, [vec(x, y)], 'void');
                call(M.size, rect, [vec(width, height)], 'void');
            }
            function label(parent, name, caption, size) {
                const item = create(name, parent);
                layout(item.rect, 0, 0, 220, 76);
                const text = add(item.go, C.Text);
                call(M.font, text, [font], 'void');
                call(M.fontSize, text, [int(size)], 'void');
                call(M.alignment, text, [int(4)], 'void');
                call(M.color, text, [color(1, 1, 1, 1)], 'void');
                call(M.raycast, text, [bool(false)], 'void');
                call(M.text, text, [str(caption)], 'void');
                return text;
            }
            function resetSampleWindow() {
                lastFrame = call(M.frame, null, [], 'int');
                lastTime = call(M.time, null, [], 'double');
                nextSample = Date.now() + 500;
            }
            function setEnabled(value) {
                state.enabled = !!value;
                call(M.active, counterGO, [bool(state.enabled)], 'void');
                call(M.text, buttonText, [str(state.enabled ? 'FPS ON' : 'FPS')], 'void');
                call(M.color, buttonImage, [state.enabled ? color(0.07, 0.42, 0.29, 0.96) : color(0.09, 0.12, 0.18, 0.96)], 'void');
                resetSampleWindow();
                state.toggles++;
                log('TOGGLE enabled=' + state.enabled + ' (counter button handler)');
            }
            function readLimitSettings() {
                return {
                    target: call(M.getTarget, null, [], 'int'),
                    vSync: call(M.getVSync, null, [], 'int'),
                    nativeTarget: call(M.getHostTarget, null, [], 'int'),
                    renderInterval: call(M.getRenderInterval, null, [], 'int')
                };
            }
            function paintLimit(settings) {
                const caption = 'CAP ' + (settings.target > 0 ? settings.target : 'AUTO');
                call(M.text, limitText, [str(caption)], 'void');
                call(M.color, limitImage, [settings.target === 120 ? color(0.36, 0.16, 0.59, 0.97) : color(0.11, 0.24, 0.39, 0.97)], 'void');
                state.limitObserved = settings.target;
                state.vSyncObserved = settings.vSync;
                state.nativeTargetObserved = settings.nativeTarget;
                state.renderIntervalObserved = settings.renderInterval;
            }
            function frameDiagnostics() {
                const settings = readLimitSettings();
                settings.focused = call(M.focused, null, [], 'bool');
                settings.effectiveRenderRate = call(M.effectiveRate, null, [], 'int');
                settings.screenRefreshHz = state.screenRefreshHz;
                return settings;
            }
            function writeLimitSettings(settings) {
                // Embedded ZEPETO also keeps its own native-host frame target.
                // Use its real SDK method; do not patch fields or replace game code.
                if (call(M.getHostTarget, null, [], 'int') !== settings.nativeTarget) {
                    call(M.setHostTarget, null, [int(settings.nativeTarget)], 'void');
                }
                if (call(M.getRenderInterval, null, [], 'int') !== settings.renderInterval) {
                    call(M.setRenderInterval, null, [int(settings.renderInterval)], 'void');
                }
                call(M.setVSync, null, [int(settings.vSync)], 'void');
                call(M.setTarget, null, [int(settings.target)], 'void');
                const readback = readLimitSettings();
                if (readback.target !== settings.target || readback.vSync !== settings.vSync || readback.renderInterval !== settings.renderInterval) {
                    throw new Error('Frame-limit API readback mismatch: ' + JSON.stringify({ requested: settings, readback: readback }));
                }
                return readback;
            }
            function nextTargetFps(current) {
                const index = FPS_STEPS.indexOf(current);
                return FPS_STEPS[(index + 1) % FPS_STEPS.length];
            }
            function applyTargetFps(target, source) {
                if (FPS_STEPS.indexOf(target) < 0) throw new Error('FPS cap is not in the permitted steps');
                if (!settingsTouched) {
                    originalSettings = readLimitSettings();
                    state.limitOriginal = Object.assign({}, originalSettings);
                    settingsTouched = true;
                }
                // Mark our intended values before a setter so partial-write cleanup
                // can restore the baseline if runtime_invoke/readback throws.
                state.limitEnabled = true;
                state.limitTarget = target;
                const readback = writeLimitSettings({ target: target, vSync: 0, nativeTarget: target, renderInterval: 1 });
                state.limitChanges++;
                paintLimit(readback);
                resetSampleWindow();
                sampleLogBudget = 3;
                nextLimitCheck = Date.now() + 1000;
                log('LIMIT_APPLIED ' + JSON.stringify({ source: source, requested: target, readback: readback.target, vSync: readback.vSync, nativeTarget: readback.nativeTarget, renderInterval: readback.renderInterval, actualFpsNotGuaranteed: true }));
            }
            function releaseLimit(reason) {
                if (!settingsTouched || !originalSettings) return;
                const current = readLimitSettings();
                // Do not overwrite a new setting made externally after our last write.
                const targetStillOurs = current.target === state.limitTarget || current.target === originalSettings.target;
                const syncStillOurs = current.vSync === 0 || current.vSync === originalSettings.vSync;
                const hostStillOurs = current.nativeTarget === state.limitTarget || current.nativeTarget === originalSettings.nativeTarget;
                const intervalStillOurs = current.renderInterval === 1 || current.renderInterval === originalSettings.renderInterval;
                if (targetStillOurs && syncStillOurs && hostStillOurs && intervalStillOurs) {
                    const restored = writeLimitSettings(originalSettings);
                    log('LIMIT_RESTORED ' + JSON.stringify({ reason: reason, settings: restored }));
                } else {
                    log('LIMIT_RESTORE_SKIPPED external settings changed: ' + JSON.stringify(current));
                }
                settingsTouched = false;
                originalSettings = null;
                state.limitEnabled = false;
                state.limitTarget = null;
                state.limitOriginal = null;
                paintLimit(readLimitSettings());
                resetSampleWindow();
            }
            function queueAction(kind, source) {
                if (pendingActions.length >= 32) { log('ACTION_QUEUE_FULL; ignored duplicate input'); return; }
                pendingActions.push({ kind: kind, source: source });
                log('BUTTON_ACTION kind=' + kind + ' source=' + source);
            }
            function selfTestActive() {
                return SELF_TEST && state.selfTest !== 'cancelled-by-user' && state.selfTest !== 'passed' && state.selfTest !== 'failed';
            }
            function realButtonInput(kind) {
                optCancelBenchmark(kind);
                if (selfTestActive()) {
                    if(testOptOwned&&kind!=='optimization')optSetEnabled(testOptOriginalWanted,'OPT test yielded to user');
                    testOptOwned=false;
                    state.selfTest = 'cancelled-by-user';
                    state.limitSelfTest = 'cancelled-by-user';
                    pendingActions = pendingActions.filter(function (a) { return a.source !== SELF_TEST_SOURCE; });
                    // A counter click must not leave a temporary test cap behind.
                    // A limit click, however, should invert the cap actually shown.
                    if (kind === 'counter' && settingsTouched) queueAction('release-limit', 'cancelled-self-test');
                    if (kind !== 'counter' && state.enabled) queueAction('counter', 'cancelled-self-test');
                    log('Self-test yielded to actual game input. No later test action will override the user.');
                }
                queueAction(kind, 'game-input');
            }
            function renderCheck(text, go, rectTransform) {
                call(M.force, null, [], 'void');
                const generator = call(M.generator, text);
                const renderer = call(M.renderer, text);
                const rect = unbox(call(M.rect, rectTransform || buttonRect).handle);
                return {
                    rootActive: call(M.activeHierarchy, root, [], 'bool'),
                    canvasActive: call(M.enabled, canvas, [], 'bool'),
                    buttonActive: call(M.activeHierarchy, go || buttonGO, [], 'bool'),
                    vertices: generator ? call(M.vertexCount, generator, [], 'int') : 0,
                    culled: renderer ? call(M.cull, renderer, [], 'bool') : true,
                    width: rect.add(8).readFloat(), height: rect.add(12).readFloat()
                };
            }
            function renderOK(r) { return r.rootActive && r.canvasActive && r.buttonActive && r.vertices > 4 && !r.culled && r.width > 0 && r.height > 0; }
            function paintOptimization() {
                if (!optText || !optImage) return;
                const caption = opt.error ? 'OPT ERR' : !opt.ready ? (opt.wanted ? 'OPT SCAN' : 'OPT OFF') : opt.enabled ? 'OPT ON' : 'OPT OFF';
                call(M.text,optText,[str(caption)],'void');
                call(M.color,optImage,[opt.enabled ? color(0.07,0.42,0.29,0.96) : color(0.12,0.18,0.25,0.97)],'void');
            }
            function build() {
                const old = call(M.find, null, [str(ROOT_NAME)]);
                if (old) {
                    call(M.active, old, [bool(false)], 'void');
                    call(M.destroy, null, [old], 'void');
                }
                for (const resource of ['LegacyRuntime.ttf', 'Arial.ttf']) {
                    try { font = call(M.fontResource, null, [C.Font.type.object, str(resource)]); }
                    catch (_) { font = null; }
                    if (font) break;
                }
                if (!font) throw new Error('No usable built-in Unity font; nothing displayed.');
                keep(font);
                const item = create(ROOT_NAME, null); root = item.go;
                call(M.active, root, [bool(false)], 'void');
                canvas = add(root, C.Canvas);
                call(M.renderMode, canvas, [int(0)], 'void');
                call(M.sorting, canvas, [int(32760)], 'void');
                const scaler = add(root, C.Scaler);
                call(M.scaleMode, scaler, [int(1)], 'void');
                call(M.reference, scaler, [vec(1080, 1920)], 'void');
                call(M.match, scaler, [float(0.5)], 'void');
                add(root, C.Raycaster);
                const b = create('FPS button', root); buttonGO = b.go; buttonRect = b.rect;
                layout(b.rect, 28, -125, 220, 76);
                buttonImage = add(b.go, C.Image);
                call(M.color, buttonImage, [color(0.09, 0.12, 0.18, 0.96)], 'void');
                call(M.raycast, buttonImage, [bool(true)], 'void');
                button = add(b.go, C.Button);
                buttonText = label(b.go, 'FPS button label', 'FPS', 32);
                const l = create('FPS limit button', root); limitGO = l.go; limitRect = l.rect;
                layout(l.rect, 260, -125, 220, 76);
                limitImage = add(l.go, C.Image);
                call(M.raycast, limitImage, [bool(true)], 'void');
                limitButton = add(l.go, C.Button);
                limitText = label(l.go, 'FPS limit label', 'CAP ...', 28);
                paintLimit(readLimitSettings());
                const o = create('Smart optimization button', root); optGO=o.go;optRect=o.rect;
                layout(o.rect,492,-125,220,76);
                optImage=add(o.go,C.Image);call(M.raycast,optImage,[bool(true)],'void');
                optButton=add(o.go,C.Button);optText=label(o.go,'Optimization label','OPT SCAN',28);paintOptimization();
                const counter = create('FPS counter', root); counterGO = counter.go; counterRect = counter.rect;
                layout(counter.rect, 28, -211, 220, 76);
                const background = add(counter.go, C.Image);
                call(M.color, background, [color(0.04, 0.06, 0.1, 0.90)], 'void');
                call(M.raycast, background, [bool(false)], 'void');
                counterText = label(counter.go, 'Measured Unity FPS', 'FPS: ...', 30);
                call(M.active, counterGO, [bool(false)], 'void');
                call(M.persistent, null, [root], 'void');
                call(M.active, root, [bool(true)], 'void');
                resetSampleWindow();
                state.ready = true;
                verifyAt = state.ticks + 2;
                nextLimitCheck = Date.now() + 1000;
                testDeadline = Date.now() + 45000;
                state.selfTest = SELF_TEST ? 'waiting-for-render' : 'disabled';
                state.limitSelfTest = SELF_TEST ? 'waiting' : 'disabled';
                monsterSandboxBuild();
                botBuild();
                log('CREATED: FPS counter, five-step cap button and reversible OPT ON/OFF; counter initially hidden. Render/API effects pending verification.');
                try {
                    const resolution = keep(call(M.resolution, null));
                    // runtime_invoke on a value-type instance receives unboxed data.
                    state.screenRefreshHz = call(M.refreshRate, unbox(resolution.handle), [], 'int');
                } catch (e) { state.screenRefreshHz = null; log('Display refresh read unavailable: ' + String(e)); }
                log('INITIAL_FRAME_DIAGNOSTICS ' + JSON.stringify(frameDiagnostics()));
                try { log('HOST_RECOMMENDED_FPS ' + call(M.recommend, null, [], 'int')); }
                catch (e) { log('Host recommendation unavailable: ' + String(e)); }
            }
            function dispose() {
                objectiveBotDispose();
                try{dmProbeCleanup();}catch(e){log('DEV_MENU_PROBE_CLEANUP_PENDING '+String(e));}
                dmRelease();
                try{mpExit('explicit-dispose');}catch(e){log('MP_UNDO_PENDING '+String(e));}
                mp.catalogRoots.splice(0).forEach(function(h){freeHandle(h);});
                try { optimizationDispose(); } catch(e) { log('OPT_UNDO_PENDING '+String(e)); }
                try { releaseLimit('explicit-dispose'); } catch (e) { log('Limit restore error: ' + String(e)); }
                if (root) { call(M.active, root, [bool(false)], 'void'); call(M.destroy, null, [root], 'void'); }
                listeners.splice(0).forEach(function (l) { l.detach(); });
                pins.splice(0).forEach(function (h) { freeHandle(h); });
                state.ready = false; state.installed = false;
                log('Disposed only this FPS overlay/listeners; restoration attempted only for still-owned frame-limit settings.');
            }
            function monitorLimit(now) {
                if (now < nextLimitCheck) return;
                nextLimitCheck = now + 1000;
                const current = readLimitSettings();
                if (state.limitEnabled && call(M.focused, null, [], 'bool') && (current.target !== state.limitTarget || current.vSync !== 0 || current.nativeTarget !== state.limitTarget || current.renderInterval !== 1)) {
                    if (!driftWindow || now - driftWindow > 10000) { driftWindow = now; driftAttempts = 0; }
                    if (++driftAttempts > 3) {
                        log('LIMIT_CONFLICT: game repeatedly replaced the cap; stopped reapplying instead of forcing an unbounded setter loop. ' + JSON.stringify(current));
                        state.limitEnabled = false; state.limitTarget = null;
                        settingsTouched = false; originalSettings = null; state.limitOriginal = null;
                    } else {
                        state.limitCorrections++;
                        log('LIMIT_DRIFT ' + JSON.stringify({ observed: current, wanted: state.limitTarget, correction: driftAttempts }));
                        applyTargetFps(state.limitTarget, 'bounded-setting-correction');
                        return;
                    }
                }
                if (current.target !== state.limitObserved || current.vSync !== state.vSyncObserved || current.nativeTarget !== state.nativeTargetObserved || current.renderInterval !== state.renderIntervalObserved) paintLimit(current);
            }
            function sampleFps(now) {
                if (!(state.enabled || state.limitEnabled || selfTestActive() || opt.enabled) || now < nextSample) return;
                const frame = call(M.frame, null, [], 'int');
                const time = call(M.time, null, [], 'double');
                const dt = time - lastTime, df = frame - lastFrame;
                if (dt > 0.1 && df >= 0) {
                    state.fps = df / dt; state.frameCount = frame; state.samples++;
                    state.lastSampleAt=now;optObserveFps(state.fps);
                    if (state.enabled) call(M.text, counterText, [str('FPS: ' + state.fps.toFixed(1))], 'void');
                    if (sampleLogBudget > 0) {
                        sampleLogBudget--;
                        log('SAMPLE ' + JSON.stringify({ fps: state.fps, frames: df, seconds: dt, requestedCap: state.limitEnabled ? state.limitTarget : null, limits: frameDiagnostics() }));
                    }
                }
                lastFrame = frame; lastTime = time; nextSample = now + 500;
            }
            function advanceSelfTest(now) {
                if (!selfTestActive()) return;
                if (now > testDeadline) {
                    state.selfTest='failed';state.limitSelfTest='failed';
                    pendingActions=pendingActions.filter(function(a){return a.source!==SELF_TEST_SOURCE;});
                    releaseLimit('self-test-timeout');if(testOptOwned)optSetEnabled(testOptOriginalWanted,'OPT test timeout');testOptOwned=false;if(state.enabled)setEnabled(false);
                    log('SELFTEST failed '+JSON.stringify({phase:testPhase,capTests:testResults}));
                } else if (testPhase===0 && state.render && state.limitRender && state.optRender && renderOK(state.render) && renderOK(state.limitRender) && renderOK(state.optRender)) {
                    state.selfTest='testing-show';testSamplesStart=state.samples;queueAction('counter',SELF_TEST_SOURCE);testPhase=1;
                } else if (testPhase===1 && state.enabled && state.samples>=testSamplesStart+2 && state.fps>0) {
                    const r=renderCheck(counterText,counterGO,counterRect);
                    if(renderOK(r)) {
                        state.counterRender=r;testFirstTarget=nextTargetFps(readLimitSettings().target);testStepIndex=0;
                        state.limitSelfTest='testing-all-five-steps';testSamplesStart=state.samples;
                        queueAction('limit',SELF_TEST_SOURCE);testPhase=2;
                    }
                } else if(testPhase===2 && state.limitEnabled && state.samples>=testSamplesStart+2) {
                    const expected=FPS_STEPS[(FPS_STEPS.indexOf(testFirstTarget)+testStepIndex)%FPS_STEPS.length];
                    const current=readLimitSettings();
                    if(current.target!==expected||current.nativeTarget!==expected||current.vSync!==0||current.renderInterval!==1)return;
                    testResults.push({target:expected,readback:current.target,nativeTarget:current.nativeTarget,measuredFps:state.fps});
                    if(++testStepIndex<FPS_STEPS.length) { testSamplesStart=state.samples;queueAction('limit',SELF_TEST_SOURCE); }
                    else {
                        releaseLimit('self-test-finished');state.limitSelfTest='passed';
                        testOptOriginalWanted=opt.wanted;testOptOwned=true;
                        state.selfTest='testing-optional-optimization';queueAction('optimization',SELF_TEST_SOURCE);testPhase=3;
                    }
                } else if(testPhase===3&&opt.ready&&opt.enabled) {
                    if(!testOptReadyAt)testOptReadyAt=now+1500;
                    if(now>=testOptReadyAt) {
                        testOptOnStats=optStats();queueAction('optimization',SELF_TEST_SOURCE);testPhase=5;
                    }
                } else if(testPhase===5&&!opt.enabled&&!opt.wanted&&opt.phase==='disabled') {
                    testOptOwned=false;state.optimizationSelfTest={sharedHandlerOnAndOff:true,onStats:testOptOnStats,
                        offStats:optStats(),undoAudit:opt.lastRestoreAudit,physicalTapSynthesized:false};
                    queueAction('counter',SELF_TEST_SOURCE);testPhase=4;
                } else if(testPhase===4 && !state.enabled && !call(M.activeSelf,counterGO,[],'bool')) {
                    state.selfTest='passed';
                    log('SELFTEST PASS '+JSON.stringify({allFiveCapSteps:testResults,temporaryFrameSettingsReleased:!settingsTouched,optimizationToggleTest:state.optimizationSelfTest,
                        allButtonsActive:call(M.activeHierarchy,buttonGO,[],'bool')&&call(M.activeHierarchy,limitGO,[],'bool')&&call(M.activeHierarchy,optGO,[],'bool'),
                        physicalTapSynthesized:false,actual120FpsGuaranteed:false}));
                }
            }
            function step() {
                if (busy || state.error) return;
                busy = true;
                try {
                    state.ticks++;
                    if (state.disposeRequested) { dispose(); return; }
                    if (!state.ready) { build(); return; }
                    optimizationTick(Date.now());
                    monsterSandboxTick(Date.now());
                    developerMenuTick(Date.now());
                    const actions = pendingActions.splice(0, 16);
                    actions.forEach(function (a) {
                        if (a.kind === 'counter') setEnabled(!state.enabled);
                        else if (a.kind === 'limit') {
                            const current = state.limitEnabled ? state.limitTarget : readLimitSettings().target;
                            applyTargetFps(nextTargetFps(current), a.source);
                        } else if (a.kind === 'release-limit') releaseLimit(a.source);
                        else if (a.kind === 'optimization') optSetEnabled(opt.ready ? !opt.enabled : !opt.wanted,a.source);
                        else if(a.kind.indexOf('bot:')===0)botAction(a.kind.slice(4),a.source);
                        else if(a.kind.indexOf('monster:')===0)mpAction(a.kind.slice(8),a.source);
                    });
                    objectiveBotTick(Date.now());
                    if (verifyAt && state.ticks >= verifyAt) {
                        state.render = renderCheck(buttonText, buttonGO, buttonRect);
                        state.limitRender = renderCheck(limitText, limitGO, limitRect);
                        state.optRender = renderCheck(optText,optGO,optRect);
                        verifyAt = 0;
                        log('COUNTER_BUTTON_RENDER_CHECK ' + JSON.stringify(state.render));
                        log('LIMIT_BUTTON_RENDER_CHECK ' + JSON.stringify(state.limitRender));
                        log('OPT_BUTTON_RENDER_CHECK '+JSON.stringify(state.optRender));
                        if (!renderOK(state.render) || !renderOK(state.limitRender) || !renderOK(state.optRender)) throw new Error('One of the FPS control buttons failed render checks');
                    }
                    const now = Date.now();
                    monitorLimit(now);
                    sampleFps(now);
                    advanceSelfTest(now);
                } catch (e) {
                    fail(e);
                    try { dispose(); } catch (cleanupError) { log('Cleanup error: ' + String(cleanupError)); }
                } finally { busy = false; }
            }
            listeners.push(Interceptor.attach(M.press.virtualAddress, {
                onEnter: function (args) {
                    if (button && args[0].equals(button.handle)) {
                        state.buttonPressEvents++;
                        log('BUTTON_PRESS kind=counter source=game-input');
                        realButtonInput('counter');
                    } else if (limitButton && args[0].equals(limitButton.handle)) {
                        state.limitPressEvents++;
                        log('BUTTON_PRESS kind=limit source=game-input');
                        realButtonInput('limit');
                    } else if (optButton && args[0].equals(optButton.handle)) {
                        opt.inputEvents++;log('BUTTON_PRESS kind=optimization source=game-input');realButtonInput('optimization');
                    } else if(bt.startButton&&args[0].equals(bt.startButton.handle)){
                        log('BUTTON_PRESS kind=bot-start source=game-input');queueAction('bot:start','game-input');
                    } else if(bt.stopButton&&args[0].equals(bt.stopButton.handle)){
                        log('BUTTON_PRESS kind=bot-stop source=game-input');queueAction('bot:stop','game-input');
                    } else {
                        const b=mp.buttons[args[0].toString()];
                        if(b&&!b.hold){mpCancelDemo();log('MP_BUTTON_PRESS '+JSON.stringify({action:b.action,source:'game-input'}));queueAction('monster:'+b.action,'game-input');}
                    }
                }
            }));
            listeners.push(Interceptor.attach(M.mpPointerDown.virtualAddress,{onEnter:function(args){
                const b=mp.buttons[args[0].toString()];if(!b||!b.hold||mp.phase!=='playing')return;
                mpCancelDemo();const pointers=mp.holds[b.hold]||(mp.holds[b.hold]={});pointers[args[1].toString()]=true;mp.pointerEvents++;
                log('MP_INPUT_DOWN '+JSON.stringify({direction:b.hold,source:'game-input'}));
            }}));
            listeners.push(Interceptor.attach(M.mpPointerUp.virtualAddress,{onEnter:function(args){
                const b=mp.buttons[args[0].toString()];if(!b||!b.hold)return;
                if(mp.holds[b.hold])delete mp.holds[b.hold][args[1].toString()];mp.pointerEvents++;
                log('MP_INPUT_UP '+JSON.stringify({direction:b.hold,source:'game-input'}));
            }}));
            listeners.push(Interceptor.attach(M.update.virtualAddress, { onLeave: step }));
            if (typeof Script.bindWeak === 'function') {
                Script.bindWeak(state, function () {
                    // No Unity API calls from this GC/unload callback. Explicit dispose
                    // restores on Update; a forced unload cannot guarantee restoration.
                    Runtime.perform(function () {
                        pins.splice(0).forEach(function (h) { freeHandle(h); });
                        opt.roots.splice(0).forEach(function(h){freeHandle(h);});
                        opt.scanRoots.splice(0).forEach(function(h){freeHandle(h);});
                        mp.roots.splice(0).forEach(function(h){freeHandle(h);});
                        mp.catalogRoots.splice(0).forEach(function(h){freeHandle(h);});
                        dmRelease();
                        botFreeHandles();
                    });
                });
            }
            setTimeout(function () {
                if (state.installed && !state.ready && !state.error) {
                    fail('No EventSystem.Update observed in 15 seconds. Keep the game foregrounded; no restart attempted.');
                    listeners.splice(0).forEach(function (l) { l.detach(); });
                    state.installed = false;
                }
            }, 15000);
            log('Scoped button/Update hooks attached. Limit changes use real Application.targetFrameRate, not a fake counter value.');
        } catch (e) { fail(e); state.installed = false; }
    });
})();
