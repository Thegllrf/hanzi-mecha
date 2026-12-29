// The browser version draws with several hundred shader programs, and the engine compiles each one when it is
// first needed: up to a tenth of a second of standing picture every time. warmPrograms() compiles them side by
// side before the game starts, in the context the game will draw with. The engine then gets the finished ones.
// The list is recorded by tools/web_probe.mjs --record. What is missing there is compiled as before.
//
// The engine compiles more than twice as many programs as it ever uses. So it does not get one when it compiles,
// but only an answer from the list to what it asks then, and the program itself when it uses it the first time.
//
// A computer takes all of them. A phone has too little memory for that: `upTo` is the last round of plain play
// that is prepared, and warmPrograms.more(round) prepares further ones while the game runs, in the shop.
window.warmPrograms = async function (canvas, url, onProgress, upTo = Infinity) {
	const answer = await fetch(url);
	if (!answer.ok) return;
	const list = await answer.json();
	const gl = canvas.getContext('webgl2', list.attributes); // The engine asks for the same and gets this one.
	if (!gl) return;
	const parallel = gl.getExtension('KHR_parallel_shader_compile');
	const real = {};
	const calls = ['shaderSource', 'compileShader', 'getShaderParameter', 'attachShader', 'detachShader', 'linkProgram', 'transformFeedbackVaryings',
		'useProgram', 'deleteProgram', 'getProgramParameter', 'getProgramInfoLog', 'getUniformLocation', 'getUniformBlockIndex', 'uniformBlockBinding',
		'getActiveUniform', 'getActiveUniforms', 'getActiveUniformBlockParameter', 'getActiveUniformBlockName', 'getActiveAttrib', 'getAttribLocation',
		'bindAttribLocation', 'getFragDataLocation', 'getTransformFeedbackVarying', 'validateProgram', 'isProgram'];
	for (const name of ['createShader', ...calls]) real[name] = gl[name].bind(gl);

	const build = (program, vertex, fragment, varyings, mode) => {
		const shaders = [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]].map(([type, source]) => {
			const shader = real.createShader(type);
			real.shaderSource(shader, source);
			real.compileShader(shader);
			real.attachShader(program, shader);
			gl.deleteShader(shader); // It goes when it is detached, or with the program.
			return shader;
		});
		if (varyings) real.transformFeedbackVaryings(program, varyings, mode);
		real.linkProgram(program);
		return shaders;
	};
	const known = new Map(list.programs.map((one) => [one.key, one]));
	const text = (rows) => Array.from(rows, (row) => list.pieces[row]).join('\n\n');
	for (const one of list.programs) for (const part of ['vertex', 'fragment', 'uniforms', 'blocks']) one[part] = Uint16Array.from(one[part]); // It stays.
	const ready = new Map(); // Key -> finished programs that the engine does not have yet.
	const keep = (key, program) => ready.set(key, [...ready.get(key) ?? [], program]);
	const pause = () => new Promise((done) => setTimeout(done, 15));
	const spent = window.warmPrograms.spent = [0, 0]; // Milliseconds for compiling and for drawing, for tools/web_probe.mjs.

	const warm = async (upTo, group) => {
		const all = upTo === Infinity;
		const todo = [];
		for (const one of list.programs) {
			// `times`: how many copies are ever used at once, often none. `rounds`: when plain play needs the first, the second and so on.
			const copies = all ? one.times : (one.rounds ?? []).filter((round) => round <= upTo).length;
			for (one.built ??= 0; one.built < copies; one.built++) todo.push(one);
		}
		const looks = (one) => (one.draws ?? []).filter((draw) => (all || draw.round <= upTo) && (one.varyings || draw.colors !== 'page'));
		const total = todo.length + todo.reduce((sum, one) => sum + looks(one).length, 0);
		let left = total;
		const step = () => onProgress?.(total - --left, total);
		const stage = todo.length && openStage(gl);
		while (todo.length && !gl.isContextLost()) {
			let since = performance.now();
			const done = [], waiting = [];
			for (const one of todo.splice(0, group)) {
				const { key, varyings, mode } = one;
				const program = gl.createProgram();
				waiting.push({ program, varyings, mode, draws: looks(one), key, shaders: build(program, text(one.vertex), text(one.fragment), varyings, mode) });
				if (waiting.length % 20 === 0) await new Promise(requestAnimationFrame);
			}
			const finish = (one) => {
				if (!real.getProgramParameter(one.program, gl.LINK_STATUS)) window.warmPrograms.failed = (window.warmPrograms.failed ?? 0) + 1;
				for (const shader of one.shaders) real.detachShader(one.program, shader); // Their texts go.
				done.push(one);
				step();
			};
			for (let last = performance.now(); waiting.length;) {
				if (parallel) {
					for (let i = waiting.length; i--;) if (real.getProgramParameter(waiting[i].program, parallel.COMPLETION_STATUS_KHR)) finish(waiting.splice(i, 1)[0]);
					if (waiting.length) await pause();
				} else {
					finish(waiting.pop());
					if (performance.now() - last > 30) await pause(last = performance.now());
				}
			}
			spent[0] += Math.round(performance.now() - since);
			since = performance.now();
			// A few at a time and not faster than the card, so that the picture keeps moving.
			while (done.length) {
				const some = [];
				for (let count = 0; done.length && count < 6; count += some.at(-1).draws.length) some.push(done.pop());
				stage.draw(some);
				const reached = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
				gl.flush();
				while (!gl.isContextLost() && gl.getSyncParameter(reached, gl.SYNC_STATUS) !== gl.SIGNALED) await new Promise((next) => setTimeout(next, 4));
				gl.deleteSync(reached);
				for (const one of some) {
					keep(one.key, one.program);
					one.draws.forEach(step);
				}
			}
			spent[1] += Math.round(performance.now() - since);
		}
		if (stage) stage.close();
	};
	await warm(upTo, upTo === Infinity ? Infinity : 24);

	// From here on the engine talks to these.
	gl.createShader = (type) => Object.assign(real.createShader(type), { kind: type });
	gl.shaderSource = (shader, source) => { shader.source = source; };
	gl.compileShader = () => {};
	gl.getShaderParameter = (shader, what) => (what === gl.COMPILE_STATUS ? true : real.getShaderParameter(shader, what));
	gl.attachShader = (program, shader) => { (program.parts ??= {})[shader.kind] = shader; };
	gl.detachShader = () => {};
	gl.transformFeedbackVaryings = (program, varyings, mode) => { program.varyings = varyings; program.mode = mode; };
	const miss = () => { window.warmPrograms.missed = (window.warmPrograms.missed ?? 0) + 1; };
	gl.linkProgram = (program) => {
		const shaders = [program.parts[gl.VERTEX_SHADER], program.parts[gl.FRAGMENT_SHADER]];
		const parts = [...shaders.map((shader) => shader.source), program.varyings];
		// The texts are long. A number stands for each, so that they need not be kept.
		program.key = `${digest(parts[0])} ${digest(parts[1])} ${program.varyings ?? ''}`;
		const one = known.get(program.key);
		if (one) {
			program.sleeping = { one, uses: 0, units: new Map(), blocks: new Map(), names: null };
		} else {
			miss();
			build(program, ...parts, program.mode);
		}
		program.parts = null;
		for (const shader of shaders) shader.source = ''; // The engine keeps its shaders, but links them only once.
	};
	/** Now the engine draws with it. */
	const wake = (program) => {
		const { one, units, blocks } = program.sleeping;
		program.sleeping = null;
		let twin = ready.get(program.key)?.pop();
		if (!twin) {
			miss();
			build(twin = gl.createProgram(), text(one.vertex), text(one.fragment), one.varyings, one.mode);
		}
		program.twin = twin;
		real.useProgram(twin);
		for (const [name, [set, ...unit]] of units) real[set](real.getUniformLocation(twin, name), ...unit);
		for (const [name, place] of blocks) real.uniformBlockBinding(twin, real.getUniformBlockIndex(twin, name), place);
		const places = program.uniformLocsById; // Emscripten keeps them here.
		for (const id in places) if (places[id]?.sleeping) places[id] = real.getUniformLocation(twin, places[id].sleeping);
	};
	const plain = (name) => name.replace(/\[.*/, '');
	const row = (rows, i) => list.pieces[rows[i]].split(' ');
	const names = (sleeping) => sleeping.names ??= new Set(Array.from(sleeping.one.uniforms, (_, i) => plain(row(sleeping.one.uniforms, i)[0])));
	// What the engine asks right after linking. It uses the program then too, but only to number the pictures.
	const answers = {
		useProgram: (program) => (program.sleeping.uses++ ? wake(program) : real.useProgram(null)),
		getProgramParameter: ({ sleeping }, what) => (what === gl.LINK_STATUS ? true : what === gl.ACTIVE_UNIFORMS ? sleeping.one.uniforms.length : 0),
		getProgramInfoLog: () => '',
		getActiveUniform: ({ sleeping }, i) => {
			const [name, type, size] = row(sleeping.one.uniforms, i);
			return { name, type: Number(type), size: Number(size) };
		},
		getUniformLocation: (program, name) => (names(program.sleeping).has(plain(name)) ? { sleeping: name, program } : null),
		getUniformBlockIndex: ({ sleeping }, name) => {
			const i = Array.from(sleeping.one.blocks, (row) => list.pieces[row]).indexOf(name);
			return i < 0 ? gl.INVALID_INDEX : i;
		},
		uniformBlockBinding: ({ sleeping }, i, place) => sleeping.blocks.set(list.pieces[sleeping.one.blocks[i]], place),
	};
	for (const name of calls.slice(calls.indexOf('useProgram'))) gl[name] = (program, ...rest) => {
		if (program?.sleeping) {
			if (answers[name]) return answers[name](program, ...rest);
			const current = gl.getParameter(gl.CURRENT_PROGRAM);
			wake(program);
			real.useProgram(current);
		}
		return real[name](program?.twin ?? program, ...rest);
	};
	real.uniform1i = gl.uniform1i.bind(gl);
	real.uniform1iv = gl.uniform1iv.bind(gl);
	gl.uniform1i = (place, unit) => (place?.sleeping ? place.program.sleeping.units.set(place.sleeping, ['uniform1i', unit]) : real.uniform1i(place, unit));
	gl.uniform1iv = (place, units, from, count) => (place?.sleeping ? place.program.sleeping.units.set(place.sleeping, ['uniform1iv', units.slice(from, from + count)]) : real.uniform1iv(place, units, from, count));
	// A shader that is freed and loaded again would be compiled again: keep it.
	gl.deleteProgram = (program) => {
		if (!program?.key) return;
		if (!program.sleeping) keep(program.key, program.twin ?? program);
		program.key = program.sleeping = null;
	};
	window.answerStates(gl);

	let last = Promise.resolve();
	window.warmPrograms.more = (upTo) => (last = last.then(() => warm(upTo, 4)).catch((error) => console.warn('warm:', error)));
};

function digest(text) {
	let a = 0xdeadbeef, b = 0x41c6ce57;
	for (let i = 0; i < text.length; i++) {
		const letter = text.charCodeAt(i);
		a = Math.imul(a ^ letter, 2654435761);
		b = Math.imul(b ^ letter, 1597334677);
	}
	a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
	b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
	return 4294967296 * (2097151 & b) + (a >>> 0);
}

// The driver finishes a program only when it is drawn for the first time with a layout of vertices, a blending and
// a kind of target. So everything is drawn once: one empty triangle into a target of 4 x 4 pixels.
// draw() leaves the context as it was. The engine remembers what it has set and would not set it again.
function openStage(gl) {
	gl.getExtension('EXT_color_buffer_float');
	gl.getExtension('EXT_color_buffer_half_float');
	const flat = gl.TEXTURE_2D, cube = gl.TEXTURE_CUBE_MAP, stack = gl.TEXTURE_2D_ARRAY, solid = gl.TEXTURE_3D;
	const bound = { [flat]: gl.TEXTURE_BINDING_2D, [cube]: gl.TEXTURE_BINDING_CUBE_MAP, [stack]: gl.TEXTURE_BINDING_2D_ARRAY, [solid]: gl.TEXTURE_BINDING_3D };
	// One unit for each kind of sampler, because two kinds may not share one.
	const kinds = [[gl.SAMPLER_2D, flat], [gl.SAMPLER_CUBE, cube], [gl.SAMPLER_2D_ARRAY, stack], [gl.SAMPLER_3D, solid],
		[gl.SAMPLER_2D_SHADOW, flat, 1], [gl.SAMPLER_2D_ARRAY_SHADOW, stack, 1], [gl.SAMPLER_CUBE_SHADOW, cube, 1],
		[gl.UNSIGNED_INT_SAMPLER_2D, flat, 2], [gl.INT_SAMPLER_2D, flat, 3]];
	const formats = [[gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE], [gl.DEPTH_COMPONENT16, gl.DEPTH_COMPONENT, gl.UNSIGNED_SHORT],
		[gl.RGBA8UI, gl.RGBA_INTEGER, gl.UNSIGNED_BYTE], [gl.RGBA8I, gl.RGBA_INTEGER, gl.BYTE]];
	const sampler = new Map(kinds.map(([type], unit) => [type, unit]));

	/** What draw() changes, and a way back. */
	const remember = () => {
		const now = (what) => gl.getParameter(what);
		const switches = [gl.BLEND, gl.SCISSOR_TEST, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE, gl.RASTERIZER_DISCARD].map((what) => [what, now(what)]);
		const program = now(gl.CURRENT_PROGRAM), vertices = now(gl.VERTEX_ARRAY_BINDING), split = now(gl.TRANSFORM_FEEDBACK_BINDING);
		const buffers = [[gl.ARRAY_BUFFER, gl.ARRAY_BUFFER_BINDING], [gl.UNIFORM_BUFFER, gl.UNIFORM_BUFFER_BINDING], [gl.TRANSFORM_FEEDBACK_BUFFER, gl.TRANSFORM_FEEDBACK_BUFFER_BINDING]]
			.map(([target, what]) => [target, now(what)]);
		const block = [gl.UNIFORM_BUFFER_BINDING, gl.UNIFORM_BUFFER_START, gl.UNIFORM_BUFFER_SIZE].map((what) => gl.getIndexedParameter(what, 0));
		const into = now(gl.DRAW_FRAMEBUFFER_BINDING), from = now(gl.READ_FRAMEBUFFER_BINDING), picture = now(gl.RENDERBUFFER_BINDING);
		const mix = [gl.BLEND_SRC_RGB, gl.BLEND_DST_RGB, gl.BLEND_SRC_ALPHA, gl.BLEND_DST_ALPHA].map(now);
		const sum = [gl.BLEND_EQUATION_RGB, gl.BLEND_EQUATION_ALPHA].map(now);
		const mask = now(gl.COLOR_WRITEMASK), view = now(gl.VIEWPORT), tint = gl.getVertexAttrib(15, gl.CURRENT_VERTEX_ATTRIB);
		const active = now(gl.ACTIVE_TEXTURE);
		const textures = kinds.map(([, target], unit) => {
			gl.activeTexture(gl.TEXTURE0 + unit);
			return now(bound[target]);
		});
		return () => {
			kinds.forEach(([, target], unit) => {
				gl.activeTexture(gl.TEXTURE0 + unit);
				gl.bindTexture(target, textures[unit]);
			});
			gl.activeTexture(active);
			for (const [what, on] of switches) gl[on ? 'enable' : 'disable'](what);
			gl.useProgram(program);
			gl.bindVertexArray(vertices);
			gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, split);
			if (block[2]) gl.bindBufferRange(gl.UNIFORM_BUFFER, 0, ...block);
			else gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, block[0]);
			for (const [target, buffer] of buffers) gl.bindBuffer(target, buffer);
			gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, into);
			gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from);
			gl.bindRenderbuffer(gl.RENDERBUFFER, picture);
			gl.blendFuncSeparate(...mix);
			gl.blendEquationSeparate(...sum);
			gl.colorMask(...mask);
			gl.viewport(...view);
			gl[tint instanceof Float32Array ? 'vertexAttrib4fv' : tint instanceof Int32Array ? 'vertexAttribI4iv' : 'vertexAttribI4uiv'](15, tint);
		};
	};

	const back = remember();
	const points = gl.createBuffer(), block = gl.createBuffer(), split = gl.createTransformFeedback();
	const written = [0, 1, 2, 3].map(() => gl.createBuffer()); // Particles do not draw but write into buffers.
	gl.bindBuffer(gl.ARRAY_BUFFER, points);
	gl.bufferData(gl.ARRAY_BUFFER, 4096, gl.STATIC_DRAW);
	gl.bindBuffer(gl.UNIFORM_BUFFER, block);
	gl.bufferData(gl.UNIFORM_BUFFER, gl.getParameter(gl.MAX_UNIFORM_BLOCK_SIZE), gl.STATIC_DRAW);
	for (const buffer of written) {
		gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, buffer);
		gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 4096, gl.DYNAMIC_COPY);
	}
	const textures = kinds.map(([, target, format = 0], unit) => {
		const texture = gl.createTexture();
		gl.activeTexture(gl.TEXTURE0 + unit);
		gl.bindTexture(target, texture);
		if (target === stack || target === solid) gl.texStorage3D(target, 1, formats[format][0], 1, 1, 1);
		else gl.texStorage2D(target, 1, formats[format][0], 1, 1);
		gl.texParameteri(target, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
		gl.texParameteri(target, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
		if (format === 1) gl.texParameteri(target, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
		return texture;
	});
	back();

	const targets = new Map(), pictures = [];
	const target = ({ colors, depth, stencil }) => {
		if (colors === 'page') return null;
		const name = JSON.stringify([colors, depth, stencil]);
		if (targets.has(name)) return targets.get(name);
		const buffer = gl.createFramebuffer();
		targets.set(name, buffer);
		gl.bindFramebuffer(gl.FRAMEBUFFER, buffer);
		const hang = (point, [format, samples]) => {
			const picture = gl.createRenderbuffer();
			pictures.push(picture);
			gl.bindRenderbuffer(gl.RENDERBUFFER, picture);
			gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, { [gl.RGBA]: gl.RGBA8, [gl.RGB]: gl.RGB8, [gl.DEPTH_COMPONENT]: gl.DEPTH_COMPONENT24 }[format] ?? format, 4, 4);
			gl.framebufferRenderbuffer(gl.FRAMEBUFFER, point, gl.RENDERBUFFER, picture);
		};
		colors.forEach((color, i) => color && hang(gl.COLOR_ATTACHMENT0 + i, color));
		gl.drawBuffers(colors.length ? colors.map((color, i) => (color ? gl.COLOR_ATTACHMENT0 + i : gl.NONE)) : [gl.NONE]);
		if (depth) hang(stencil ? gl.DEPTH_STENCIL_ATTACHMENT : gl.DEPTH_ATTACHMENT, depth);
		return buffer;
	};

	const draw = (programs) => {
		if (!programs.some((one) => one.draws.length)) return;
		const back = remember();
		for (const what of [gl.SCISSOR_TEST, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE]) gl.disable(what);
		kinds.forEach(([, target], unit) => {
			gl.activeTexture(gl.TEXTURE0 + unit);
			gl.bindTexture(target, textures[unit]);
		});
		gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, block);
		gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, split);
		gl.viewport(0, 0, 4, 4);
		gl.vertexAttribI4ui(15, 0, 0, 0, 0); // The engine's colour of an instance, for what has none.
		for (const { program, draws, varyings, mode: way } of programs) {
			gl.useProgram(program);
			const samplers = [];
			for (let u = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); u--;) {
				const { name, type, size } = gl.getActiveUniform(program, u);
				if (sampler.has(type)) samplers.push([gl.getUniformLocation(program, name), size, sampler.get(type)]);
			}
			for (const [place, size, unit] of samplers) gl.uniform1iv(place, Array(size).fill(unit));
			for (const { mode, layout, blend, mask, ...kind } of draws) {
				gl.bindFramebuffer(gl.FRAMEBUFFER, target(kind));
				const vertices = gl.createVertexArray();
				gl.bindVertexArray(vertices);
				gl.bindBuffer(gl.ARRAY_BUFFER, points);
				for (const [at, size, type, normalized, whole, stride, divisor] of layout) {
					gl.enableVertexAttribArray(at);
					if (whole) gl.vertexAttribIPointer(at, size, type, stride, 0);
					else gl.vertexAttribPointer(at, size, type, normalized, stride, 0);
					gl.vertexAttribDivisor(at, divisor);
				}
				gl[blend ? 'enable' : 'disable'](gl.BLEND);
				if (blend) {
					gl.blendFuncSeparate(...blend.slice(0, 4));
					gl.blendEquationSeparate(...blend.slice(4));
				}
				gl.colorMask(...mask);
				if (varyings) {
					const buffers = way === gl.SEPARATE_ATTRIBS ? varyings.length : 1;
					for (let b = 0; b < buffers; b++) gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, b, written[b]);
					gl.enable(gl.RASTERIZER_DISCARD);
					gl.beginTransformFeedback(mode);
					gl.drawArrays(mode, 0, 3);
					gl.endTransformFeedback();
					gl.disable(gl.RASTERIZER_DISCARD);
					for (let b = 0; b < buffers; b++) gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, b, null);
				} else {
					gl.drawArraysInstanced(mode, 0, 3, 1);
				}
				gl.deleteVertexArray(vertices);
			}
			for (const [place, size] of samplers) gl.uniform1iv(place, Array(size).fill(0)); // As the engine expects it.
		}
		back();
	};
	const close = () => {
		for (const buffer of [points, block, ...written]) gl.deleteBuffer(buffer);
		for (const buffer of targets.values()) gl.deleteFramebuffer(buffer);
		for (const picture of pictures) gl.deleteRenderbuffer(picture);
		for (const texture of textures) gl.deleteTexture(texture);
		gl.deleteTransformFeedback(split);
		const error = gl.getError();
		if (error) console.warn('warm: GL error', error);
	};
	return { draw, close };
}

// Once in every picture Emscripten asks whether the scissor test is on, and the browser passes that on to the
// graphics card and waits until all drawing is done: 40 % of the working time of a picture. It is known here.
window.answerStates = function (gl) {
	if (!gl || gl.answers) return;
	gl.answers = true;
	const on = new Map([gl.SCISSOR_TEST, gl.BLEND, gl.DEPTH_TEST, gl.STENCIL_TEST, gl.CULL_FACE].map((what) => [what, gl.isEnabled(what)]));
	const { enable, disable, getParameter } = gl;
	gl.enable = (what) => {
		if (on.has(what)) on.set(what, true);
		enable.call(gl, what);
	};
	gl.disable = (what) => {
		if (on.has(what)) on.set(what, false);
		disable.call(gl, what);
	};
	gl.getParameter = (what) => on.get(what) ?? getParameter.call(gl, what);
};
