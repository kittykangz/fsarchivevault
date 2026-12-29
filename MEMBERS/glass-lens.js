// glass-lens.js
// Two things share one glass model (convex squircle bevel -> surface normal -> Snell refraction with
// per-channel dispersion, directional specular on the rim):
//   GlassLens.init({...})  the lightbox zoom lens (WebGL1, magnified natural-resolution image)
//   GlassCue.play({...})   the lightbox open effect: a frosted sheet with an expanding liquid-glass hole (WebGL2)
(function () {
    'use strict';

    // shared GLSL
    // Bevel profile h(x) = (1 - (1-x)^4)^(1/4): flat in the middle, steep at the rim. x = 0 at the edge, 1 once
    // you are `bwE` pixels inside it. Returns the surface normal; nOut is the 2D outward direction.
    const BEVEL_GLSL = `
        vec3 bevelNormal(float sd, vec2 nOut, float bwE, float thick, out float x, out float h) {
            x = clamp(-sd / bwE, 0.0, 1.0);
            float q = 1.0 - x, q3 = q * q * q, q4 = q3 * q;
            float base = max(1.0 - q4, 1e-3);
            h = pow(base, 0.25);
            float dh = min(q3 / pow(base, 0.75), 6.0);
            return normalize(vec3(nOut * (thick * dh / bwE), 1.0));
        }
    `;

    function createShader(gl, type, src) {
        const s = gl.createShader(type);
        gl.shaderSource(s, src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
            console.error(gl.getShaderInfoLog(s));
        }
        return s;
    }

    function createProgram(gl, vsSrc, fsSrc) {
        const p = gl.createProgram();
        gl.attachShader(p, createShader(gl, gl.VERTEX_SHADER, vsSrc));
        gl.attachShader(p, createShader(gl, gl.FRAGMENT_SHADER, fsSrc));
        gl.linkProgram(p);
        if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error(gl.getProgramInfoLog(p));
        return p;
    }

    // zoom lens
    // Sizes are fractions of the lens radius, so the look holds at any lens size.
    const LENS_DEFAULTS = {
        bevel: 0.22,      // bevel width
        thickness: 0.31,  // glass thickness (how hard the rim bends the image)
        ior: 2.2,
        dispersion: 0.12, // IOR spread between R and B
        ca: 0.05,         // extra offset spread between channels
        specular: 0.75,
        light: 148        // degrees, 0 = right, 90 = up
    };

    const lensFrag = `
        #ifdef GL_FRAGMENT_PRECISION_HIGH
        precision highp float;
        #else
        precision mediump float;
        #endif

        uniform sampler2D u_image;
        uniform vec2 u_imageSize;
        uniform vec2 u_mouse;      // lens centre, canvas px, origin bottom-left
        uniform vec2 u_centerNat;  // natural-image pixel under the lens centre (y already flipped)
        uniform float u_radius;
        uniform float u_zoom;
        uniform float u_bw, u_thick, u_ior, u_disp, u_ca, u_spec, u_light;

        ${BEVEL_GLSL}

        void main() {
            vec2 lo = gl_FragCoord.xy - u_mouse;
            float L = max(length(lo), 1e-3);
            float sd = L - u_radius;
            float inside = 1.0 - smoothstep(-0.75, 0.75, sd);
            if (inside <= 0.0) discard;

            vec2 n = lo / L;
            float bwE = max(min(u_bw, u_radius), 1.0);
            float x, h;
            vec3 N = bevelNormal(sd, n, bwE, u_thick, x, h);
            float travel = u_thick * (0.3 + 0.7 * h);

            vec3 I = vec3(0.0, 0.0, -1.0);
            vec3 rr = refract(I, N, 1.0 / (u_ior - u_disp));
            vec3 rg = refract(I, N, 1.0 / u_ior);
            vec3 rb = refract(I, N, 1.0 / (u_ior + u_disp));
            vec2 oR = rr.xy / max(-rr.z, 0.05) * travel * (1.0 - u_ca);
            vec2 oG = rg.xy / max(-rg.z, 0.05) * travel;
            vec2 oB = rb.xy / max(-rb.z, 0.05) * travel * (1.0 + u_ca);

            // lens pixels -> natural image pixels is a divide by the zoom
            vec2 uvR = (u_centerNat + (lo + oR) / u_zoom) / u_imageSize;
            vec2 uvG = (u_centerNat + (lo + oG) / u_zoom) / u_imageSize;
            vec2 uvB = (u_centerNat + (lo + oB) / u_zoom) / u_imageSize;
            vec3 col = vec3(texture2D(u_image, uvR).r, texture2D(u_image, uvG).g, texture2D(u_image, uvB).b);

            vec2 Ld = vec2(cos(u_light), sin(u_light));
            float rim = pow(1.0 - x, 2.2);
            float hl = pow(max(dot(n, Ld), 0.0), 3.0) + 0.55 * pow(max(dot(n, -Ld), 0.0), 3.0);
            float edge = 1.0 - smoothstep(0.0, 1.8, -sd);
            col += (hl * rim * 0.9 + edge * 0.18) * u_spec;

            gl_FragColor = vec4(col, inside);
        }
    `;

    const lensVert = `
        attribute vec2 a_position;
        void main() {
            gl_Position = vec4(a_position, 0.0, 1.0);
        }
    `;

    function init(opts) {
        const container = document.getElementById(opts.containerId);
        if (!container) {
            console.error('GlassLens: container not found:', opts.containerId);
            return;
        }

        const radius = opts.radius || 160;               // CSS px
        const cfg = Object.assign({}, LENS_DEFAULTS, opts.look || {});
        ['bevel', 'thickness', 'ior', 'dispersion', 'ca', 'specular', 'light'].forEach(k => {
            if (typeof opts[k] === 'number') cfg[k] = opts[k];
        });

        const canvas = document.createElement('canvas');
        canvas.style.position = 'absolute';
        canvas.style.top = '0';
        canvas.style.left = '0';
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        canvas.style.pointerEvents = 'none';
        container.style.position = container.style.position || 'absolute';
        container.appendChild(canvas);

        const gl = canvas.getContext('webgl', { premultipliedAlpha: false });
        if (!gl) {
            console.error('GlassLens: WebGL not supported');
            return;
        }

        const program = createProgram(gl, lensVert, lensFrag);
        gl.useProgram(program);

        const posBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, posBuffer);
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
        const aPos = gl.getAttribLocation(program, 'a_position');
        gl.enableVertexAttribArray(aPos);
        gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);

        const U = {};
        ['u_image', 'u_imageSize', 'u_mouse', 'u_centerNat', 'u_radius', 'u_zoom', 'u_bw', 'u_thick', 'u_ior',
         'u_disp', 'u_ca', 'u_spec', 'u_light'].forEach(n => { U[n] = gl.getUniformLocation(program, n); });

        let mouse = { x: 0, y: 0 };        // CSS px relative to the container, origin bottom-left
        let centerNat = { x: 0, y: 0 };
        let zoom = 1.0;
        let rafId = 0;
        let destroyed = false;
        let texReady = false;
        let img;

        // canvas px = container * dpr; render() scales by the actual canvas/CSS ratio, so it stays
        // correct even if something else resizes the canvas.
        function resize() {
            const rect = container.getBoundingClientRect();
            const dpr = Math.min(window.devicePixelRatio || 1, 2);
            canvas.width = Math.max(1, Math.round(rect.width * dpr));
            canvas.height = Math.max(1, Math.round(rect.height * dpr));
            request();
        }
        window.addEventListener('resize', resize);

        function request() {
            if (!rafId && !destroyed) rafId = requestAnimationFrame(render);
        }

        function render() {
            rafId = 0;
            if (destroyed || !texReady) return;
            const rect = container.getBoundingClientRect();
            const s = canvas.width / (rect.width || canvas.width);
            const r = radius * s;

            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);

            gl.uniform1i(U.u_image, 0);
            gl.uniform2f(U.u_imageSize, img.naturalWidth || img.width, img.naturalHeight || img.height);
            gl.uniform2f(U.u_mouse, mouse.x * s, mouse.y * s);
            gl.uniform2f(U.u_centerNat, centerNat.x, centerNat.y);
            gl.uniform1f(U.u_zoom, zoom * s);   // lens px -> natural px, in canvas px
            gl.uniform1f(U.u_radius, r);
            gl.uniform1f(U.u_bw, r * cfg.bevel);
            gl.uniform1f(U.u_thick, r * cfg.thickness);
            gl.uniform1f(U.u_ior, cfg.ior);
            gl.uniform1f(U.u_disp, cfg.dispersion);
            gl.uniform1f(U.u_ca, cfg.ca);
            gl.uniform1f(U.u_spec, cfg.specular);
            gl.uniform1f(U.u_light, cfg.light * Math.PI / 180);
            gl.drawArrays(gl.TRIANGLES, 0, 6);
        }

        function initializeTexture() {
            if (destroyed) return;
            const tex = gl.createTexture();
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            texReady = true;
            request();
        }

        resize();

        if (opts.imageElement instanceof HTMLImageElement) {
            img = opts.imageElement;           // already loaded and shared
            initializeTexture();
        } else {
            img = new Image();
            img.crossOrigin = 'anonymous';
            img.onload = initializeTexture;
            img.src = opts.imageSrc;
        }

        return {
            setPointer(x, y) {
                const rect = container.getBoundingClientRect();
                mouse.x = x - rect.left;
                mouse.y = rect.height - (y - rect.top);
                request();
            },
            setCenter(nx, ny) {
                centerNat.x = nx;
                centerNat.y = ny;
                request();
            },
            setZoom(z) {
                zoom = z;
                request();
            },
            resize,
            destroy() {
                if (destroyed) return;
                destroyed = true;
                if (rafId) cancelAnimationFrame(rafId);
                window.removeEventListener('resize', resize);
                const loseCtx = gl.getExtension('WEBGL_lose_context');
                if (loseCtx) loseCtx.loseContext();
                if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
            }
        };
    }

    window.GlassLens = { init };

    // open cue
    // Frosted sheet with a liquid-glass hole that opens from the face and expands until the sheet is gone.
    // The canvas is transparent wherever the effect is off, and its alpha is the effect amount, so it fades in
    // and out over the real <img> with no visible swap.
    const CUE = {
        bw: 140, thick: 10,           // CSS px
        ior: 1.3, disp: 0, ca: 0.2,
        fin: 0, fout: 0,             // blur radius (CSS px) inside the glass / on the sheet
        dim: 0,                        // darkening of the sheet, 0..1
        spec: 0.08, light: 300,
        wob: 0.08,                     // liquid wobble of the edge
        shadow: 0.0,
        dur: 10000,                     // ms
        // edge exit: the rim thins out and is gone before it touches the image border
        exit: 1,                       // 1 = on, 0 = old ending
        gap: 20,                       // CSS px from the border where the rim is fully gone
        zone: 120,                     // CSS px before that over which it shrinks
        curve: 1,                      // >1 starts thinning early, <1 holds on then drops
        // start radius, in face heights: small faces get `far`, big faces `close`, smoothly in between
        far: 2.6, close: 0.8, sizeFar: 0.06, sizeClose: 0.30, minR: 0.16,   // minR: share of the image's short side
        maxDpr: 2, maxPx: 2600         // render resolution caps
    };

    const cueVert = '#version 300 es\nvoid main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}';
    const cueFrag = `#version 300 es
        precision highp float;
        uniform sampler2D u_tex;
        uniform vec2 u_res, u_face;
        uniform float u_r, u_bw, u_thick, u_ior, u_disp, u_ca, u_fin, u_fout, u_dim, u_spec, u_light,
                      u_wob, u_shadow, u_amp, u_time, u_lodMax,
                      u_exit, u_gap, u_zone, u_curve;
        out vec4 o;

        float lodFor(float px) { return clamp(log2(max(px, 1.0)), 0.0, u_lodMax); }
        vec3 tap(vec2 pos, float lod) { return textureLod(u_tex, pos / u_res, lod).rgb; }
        vec3 frost(vec2 pos, float px) {
            if (px < 0.5) return tap(pos, 0.0);
            float lod = lodFor(px), d = px * 0.55;
            return 0.2 * (tap(pos, lod) + tap(pos + vec2(d, d), lod) + tap(pos + vec2(-d, d), lod)
                        + tap(pos + vec2(d, -d), lod) + tap(pos + vec2(-d, -d), lod));
        }
        ${BEVEL_GLSL}

        void main() {
            vec2 fp = vec2(gl_FragCoord.x, u_res.y - gl_FragCoord.y);
            if (u_amp <= 0.001) { o = vec4(0.0); return; }
            vec2 p = fp - u_face;
            float L = max(length(p), 1e-3);
            vec2 n = p / L;
            float a = atan(p.y, p.x);
            float R = u_r * (1.0 + u_wob * (sin(3.0 * a + u_time * 2.3) + 0.6 * sin(5.0 * a - u_time * 1.7)));
            float sd = L - R;
            // k: 1 in open picture, falling to 0 within u_gap of the nearest border
            float border = min(min(fp.x, u_res.x - fp.x), min(fp.y, u_res.y - fp.y));
            float k = mix(1.0, pow(smoothstep(u_gap, u_gap + max(u_zone, 1.0), border), u_curve), u_exit);
            float bwE = max(min(u_bw, R) * k, 1.0);
            float thick = u_thick * k;
            float inside = 1.0 - smoothstep(-0.75, 0.75, sd);
            float x, h;
            vec3 N = bevelNormal(sd, n, bwE, thick, x, h);
            float travel = thick * (0.3 + 0.7 * h);

            vec3 I = vec3(0.0, 0.0, -1.0);
            vec3 rr = refract(I, N, 1.0 / (u_ior - u_disp));
            vec3 rg = refract(I, N, 1.0 / u_ior);
            vec3 rb = refract(I, N, 1.0 / (u_ior + u_disp));
            float lod = lodFor(u_fin);
            vec3 inCol = vec3(tap(fp + rr.xy / max(-rr.z, 0.05) * travel * (1.0 - u_ca), lod).r,
                              tap(fp + rg.xy / max(-rg.z, 0.05) * travel, lod).g,
                              tap(fp + rb.xy / max(-rb.z, 0.05) * travel * (1.0 + u_ca), lod).b);

            vec3 outCol = frost(fp, u_fout * u_amp) * (1.0 - u_dim * u_amp);
            float sh = u_shadow * u_amp * exp(-max(sd, 0.0) / (u_bw * 0.7 + 1.0)) * 0.5 * k;
            outCol *= 1.0 - sh * (1.0 - inside);

            vec2 Ld = vec2(cos(u_light), -sin(u_light));
            float rim = pow(1.0 - x, 2.2);
            float hl = pow(max(dot(n, Ld), 0.0), 3.0) + 0.55 * pow(max(dot(n, -Ld), 0.0), 3.0);
            float edge = 1.0 - smoothstep(0.0, 1.8, -sd);
            vec3 col = mix(outCol, inCol, inside);
            col += (hl * rim * 0.9 + edge * 0.18) * u_spec * inside * k;
            // near the rim the sheet clears with it, so no hard cut is left behind
            float nearRim = 1.0 - smoothstep(0.0, u_bw + 1.0, abs(sd));
            o = vec4(col, u_amp * mix(1.0, k, nearRim));   // alpha = effect amount: composites to mix(image, effect, amp)
        }`;

    const Cue = (function () {
        let canvas = null, gl = null, prog = null, tex = null, scratch = null;
        let tried = false, ok = false;
        let raf = 0, token = 0;
        const U = {};

        function setup() {
            if (tried) return ok;
            tried = true;
            try {
                canvas = document.createElement('canvas');
                canvas.id = 'lbGlassCue';
                canvas.style.cssText = 'position:absolute;left:0;top:0;pointer-events:none;z-index:2;display:none';
                canvas.setAttribute('aria-hidden', 'true');
                gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: false, antialias: false });
                if (!gl) return (ok = false);
                prog = createProgram(gl, cueVert, cueFrag);
                if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return (ok = false);
                gl.useProgram(prog);
                ['u_tex', 'u_res', 'u_face', 'u_r', 'u_bw', 'u_thick', 'u_ior', 'u_disp', 'u_ca', 'u_fin', 'u_fout',
                 'u_dim', 'u_spec', 'u_light', 'u_wob', 'u_shadow', 'u_amp', 'u_time', 'u_lodMax',
                 'u_exit', 'u_gap', 'u_zone', 'u_curve']
                    .forEach(n => { U[n] = gl.getUniformLocation(prog, n); });
                gl.bindVertexArray(gl.createVertexArray());
                scratch = document.createElement('canvas');
                ok = true;
            } catch (e) {
                console.error('GlassCue: setup failed', e);
                ok = false;
            }
            return ok;
        }

        const ss = (a, b, v) => { v = Math.min(Math.max((v - a) / (b - a), 0), 1); return v * v * (3 - 2 * v); };
        const easeOut = u => 1 - Math.pow(1 - u, 3);

        function stop() {
            token++;
            if (raf) { cancelAnimationFrame(raf); raf = 0; }
            if (canvas) canvas.style.display = 'none';
            if (gl && tex) { gl.deleteTexture(tex); tex = null; }
        }

        // opts: { image, wrapper, face: {cx, cy, h}, shouldContinue }
        function play(opts) {
            if (!setup()) return false;
            stop();
            const my = token;
            const img = opts.image, wrapper = opts.wrapper, face = opts.face;
            if (!img || !wrapper || !face) return false;
            const r = img.getBoundingClientRect();
            const w = wrapper.getBoundingClientRect();
            if (!r.width || !r.height) return false;

            let cw = Math.round(r.width * Math.min(window.devicePixelRatio || 1, CUE.maxDpr));
            let ch = Math.round(r.height * Math.min(window.devicePixelRatio || 1, CUE.maxDpr));
            const k = Math.min(1, CUE.maxPx / Math.max(cw, ch));
            cw = Math.max(1, Math.round(cw * k));
            ch = Math.max(1, Math.round(ch * k));
            const s = cw / r.width;   // canvas px per CSS px

            if (canvas.parentNode !== wrapper) wrapper.appendChild(canvas);
            canvas.style.left = (r.left - w.left - wrapper.clientLeft) + 'px';
            canvas.style.top = (r.top - w.top - wrapper.clientTop) + 'px';
            canvas.style.width = r.width + 'px';
            canvas.style.height = r.height + 'px';
            canvas.width = cw;
            canvas.height = ch;
            gl.viewport(0, 0, cw, ch);

            // The texture is the image drawn at canvas resolution, so texel = pixel and blur levels are in screen px.
            scratch.width = cw;
            scratch.height = ch;
            const sctx = scratch.getContext('2d');
            sctx.imageSmoothingQuality = 'high';
            sctx.drawImage(img, 0, 0, cw, ch);
            tex = gl.createTexture();
            gl.activeTexture(gl.TEXTURE0);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, scratch);
            gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

            // Start radius from the face height, same shape as the grid's size-aware centring.
            const fh = face.h || (CUE.sizeFar + CUE.sizeClose) / 2;
            const kf = ss(CUE.sizeFar, CUE.sizeClose, fh);
            const R0 = Math.max(fh * r.height * (CUE.far + (CUE.close - CUE.far) * kf),
                                CUE.minR * Math.min(r.width, r.height));
            const fx = face.cx * r.width, fy = face.cy * r.height;
            const maxR = Math.hypot(Math.max(fx, r.width - fx), Math.max(fy, r.height - fy)) + CUE.bw * 1.6;

            gl.uniform1i(U.u_tex, 0);
            gl.uniform2f(U.u_res, cw, ch);
            gl.uniform2f(U.u_face, face.cx * cw, face.cy * ch);
            gl.uniform1f(U.u_bw, CUE.bw * s);
            gl.uniform1f(U.u_thick, CUE.thick * s);
            gl.uniform1f(U.u_ior, CUE.ior);
            gl.uniform1f(U.u_disp, CUE.disp);
            gl.uniform1f(U.u_ca, CUE.ca);
            gl.uniform1f(U.u_fin, CUE.fin * s);
            gl.uniform1f(U.u_fout, CUE.fout * s);
            gl.uniform1f(U.u_dim, CUE.dim);
            gl.uniform1f(U.u_spec, CUE.spec);
            gl.uniform1f(U.u_light, CUE.light * Math.PI / 180);
            gl.uniform1f(U.u_wob, CUE.wob);
            gl.uniform1f(U.u_shadow, CUE.shadow);
            gl.uniform1f(U.u_lodMax, Math.floor(Math.log2(Math.max(cw, ch))));

            gl.uniform1f(U.u_exit, CUE.exit);
            gl.uniform1f(U.u_gap, CUE.gap * s);
            gl.uniform1f(U.u_zone, CUE.zone * s);
            gl.uniform1f(U.u_curve, CUE.curve);
            // radius at which no rim is left inside the gap, so the cue can end there
            const reach = Math.hypot(Math.max(Math.max(fx, r.width - fx) - CUE.gap, 0),
                                     Math.max(Math.max(fy, r.height - fy) - CUE.gap, 0));
            const endR = Math.min(maxR, (reach + CUE.bw) / Math.max(1 - 1.6 * CUE.wob, 0.5));

            canvas.style.display = 'block';
            const t0 = performance.now();

            function frame(now) {
                raf = 0;
                if (my !== token) return;
                if (opts.shouldContinue && !opts.shouldContinue()) { stop(); return; }
                const t = Math.min(Math.max((now - t0) / CUE.dur, 0), 1);
                const R = R0 + (maxR - R0) * easeOut(t);
                const out = CUE.exit ? ss(endR - Math.max(CUE.zone, 60) * 1.5, endR, R) : 0;
                const amp = ss(0, 0.06, t) * (1 - ss(0.85, 1, t)) * (1 - out);
                gl.uniform1f(U.u_r, R * s);
                gl.uniform1f(U.u_amp, amp);
                gl.uniform1f(U.u_time, performance.now() / 1000);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
                if (t < 1 && !(CUE.exit && R >= endR)) raf = requestAnimationFrame(frame);
                else stop();
            }
            raf = requestAnimationFrame(frame);
            return true;
        }

        return { config: CUE, isSupported: setup, play, stop };
    })();

    window.GlassCue = Cue;
})();