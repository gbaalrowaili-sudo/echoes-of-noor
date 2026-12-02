/* Echoes of Noor — dependency-free game server. */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = Number(process.env.PORT || 3000);
// The game runs from `public/` locally and also supports a flat source upload
// to GitHub/Render, where the page files sit beside this server file.
const ROOT = fs.existsSync(path.join(__dirname, 'public')) ? path.join(__dirname, 'public') : __dirname;
const ROOM_TTL = 1000 * 60 * 60 * 6;
const TURN_MS = 30000;
const REVEAL_MS = 4000;
const rooms = new Map();

const scenes = [
  { id: 'signal', chapter: 'الفصل الأول · الإشارة الأخيرة', text: 'قبل الفجر بقليل، توقفت كل ساعات مدينة «نُور» عند 04:17. تصلكما رسالة من المنارة المهجورة: «الذاكرة تغرق، ابحثا عن المفتاح قبل أول ضوء».', question: 'كيف تدخلان المنارة؟', choices: [{ id: 'archive', icon: '⌁', label: 'فتّشا دفتر الحارس', hint: 'معرفة الماضي أولاً' }, { id: 'beacon', icon: '◉', label: 'شغّلا ضوء المنارة', hint: 'دعوا المدينة تعرف' }] },
  { id: 'crossroads', chapter: 'الفصل الثاني · أثران في الضباب', text: room => room.path[0] === 'archive' ? 'بين صفحات الدفتر تجدون اسم «سُهى» وخريطة بنصف ختم. يقود الأثر إلى مكتبة مقفلة وإلى نفق تحت الساحة.' : 'أضاءت المنارة لثانية، فردّ عليها ضوءٌ من تحت الساحة. ترك شخص مجهول مفتاح مكتبة ورسالة: «لا تطاردوا النور وحده».', question: 'أي طريق تختاران؟', choices: [{ id: 'library', icon: '▤', label: 'المكتبة القديمة', hint: 'فتّشوا عن اسم سُهى' }, { id: 'tunnel', icon: '◌', label: 'النفق السفلي', hint: 'اتبعوا الإشارة فوراً' }] },
  { id: 'trust', chapter: 'الفصل الثالث · صوت سُهى', text: room => room.path[1] === 'library' ? 'تكتشفان أن سُهى صممت جهازاً لحفظ الذكريات بعد أن فقدت مدينتها قصصها. فجأة يصل تسجيل بصوتها: «الجهاز خائف، لا شرير». ' : 'في نهاية النفق تجدون الجهاز يهمس بأسماء الناس. يظهر تسجيل لسُهى: «صنعته لحماية الذكريات، لكنه لم يتعلم متى يتوقف». ', question: 'كيف تتعاملان مع صوتها؟', choices: [{ id: 'listen', icon: '◌', label: 'اسمعا الرسالة كاملة', hint: 'الفهم قبل الحكم' }, { id: 'override', icon: '⌘', label: 'ادخلا رمز الإيقاف', hint: 'أوقفوا الخطر الآن' }] },
  { id: 'sacrifice', chapter: 'الفصل الرابع · ثمن الحقيقة', text: room => room.path[2] === 'listen' ? 'يكشف التسجيل أن الجهاز يحتاج ذكرى حقيقية ليعرف الفرق بين الحماية والسيطرة. تظهر صورتان من طفولة سُهى على الشاشة.' : 'يتباطأ الجهاز، لكن رمز الإيقاف يطلب دليلاً بشرياً. تظهر صورتان من طفولة سُهى على الشاشة، وتنتظران قراراً منكما.', question: 'ما الذي تقدمانه للجهاز؟', choices: [{ id: 'share', icon: '✦', label: 'شاركا ذكرى سعيدة', hint: 'علّماه لماذا نحمي الذاكرة' }, { id: 'truth', icon: '◇', label: 'شاركا حقيقة مؤلمة', hint: 'علّماه لماذا لا نمحو الألم' }] },
  { id: 'ending', chapter: 'الفصل الخامس · فجر نُور', text: 'يسكن الجهاز ويعرض آخر سؤال: «هل تريدون أن أعيد كل شيء كما كان، أم أتعلم من البشر وأبقى تحت حراستهم؟» شمس الصباح على بعد لحظات.', question: 'ما مستقبل ذاكرة المدينة؟', choices: [{ id: 'restore', icon: '☀', label: 'أعيدوا الذكريات للجميع', hint: 'حتى الخسارة جزء منّا' }, { id: 'guard', icon: '◈', label: 'أبقوا الجهاز بحراسة', hint: 'حماية يتابعها البشر' }] }
];

function cleanName(value) { return String(value || '').replace(/[<>]/g, '').trim().slice(0, 18) || 'مستكشف'; }
function code() { return crypto.randomBytes(4).toString('hex').toUpperCase().slice(0, 6); }
function token() { return crypto.randomBytes(24).toString('hex'); }
function now() { return Date.now(); }
function currentScene(room) { return scenes[room.sceneIndex]; }
function validSession(room, session) { return room && room.players.find(player => player.session === session); }
function toPublic(room, session) {
  const me = validSession(room, session);
  const state = { ok: true, code: room.code, phase: room.phase, sceneIndex: room.sceneIndex, players: room.players.map(player => ({ name: player.name, isHost: player.isHost, submitted: Boolean(room.answers[player.session]) })), canStart: Boolean(me && me.isHost && room.players.length === 2 && room.phase === 'lobby'), message: room.message || '' };
  if (room.phase === 'scene') { const scene = currentScene(room); state.scene = { id: scene.id, chapter: scene.chapter, text: typeof scene.text === 'function' ? scene.text(room) : scene.text, question: scene.question, choices: scene.choices }; state.deadline = room.deadline; state.myChoice = me ? room.answers[me.session] || null : null; }
  if (room.phase === 'reveal') state.reveal = room.reveal;
  if (room.phase === 'ending') state.ending = room.ending;
  return state;
}
function setScene(room) { room.phase = 'scene'; room.answers = {}; room.deadline = now() + TURN_MS; room.message = ''; }
function resolve(room, timeout) {
  if (room.phase !== 'scene') return;
  const scene = currentScene(room); const values = room.players.map(player => room.answers[player.session]).filter(Boolean);
  const agreement = values.length === 2 && values[0] === values[1]; const winning = agreement ? values[0] : values[0] || scene.choices[0].id;
  room.path.push(winning); room.decisions.push({ scene: scene.id, winning, agreement, timeout, count: values.length });
  const choice = scene.choices.find(item => item.id === winning);
  room.reveal = { title: agreement ? 'قرار موحّد' : timeout ? 'انتهى الوقت' : 'قرار مشترك', text: agreement ? `اتفقتما على «${choice.label}». الثقة بينكما فتحت المسار.` : `المسار اختار «${choice.label}». اختلافكما أصبح جزءاً من الحكاية.` };
  room.phase = 'reveal'; room.revealUntil = now() + REVEAL_MS;
}
function makeEnding(room) {
  const finalChoice = room.path[room.path.length - 1]; const agreements = room.decisions.filter(decision => decision.agreement).length;
  const intro = finalChoice === 'restore' ? { title: 'حُرّاس الذاكرة', text: 'فتحتم أبواب الجهاز فعادت إلى نُور ضحكاتها ودموعها وقصصها الناقصة. فهمت سُهى أن الذاكرة لا تُنقذ بإخفاء الألم، بل بمشاركة معناه.' } : { title: 'عهد المنارة', text: 'لم تغلقا الجهاز، بل جعلتماه مصباحاً تحت نظر أهل المدينة. بقيت الذكريات في أمان، وصار لكل قرار بشري حارسٌ يراجعه.' };
  room.phase = 'ending'; room.ending = { ...intro, agreements, decisions: room.decisions.map((decision, index) => ({ chapter: index + 1, choice: decision.winning, agreement: decision.agreement })), answers: ['من أرسل الرسالة؟ سُهى، حارسة المنارة السابقة. اختارتكما لأن إنقاذ الذاكرة يحتاج لاعبين يتعاونان.', 'هل كان الجهاز شريراً؟ لا. كان يحاول حماية الناس، لكنه افتقد الفهم الإنساني للفرق بين الحزن والضرر.', `كيف كان تعاونكما؟ اتفقتما في ${agreements} من أصل ${scenes.length} قرارات. الاتفاق قوة، والاختلاف يمكن أن يصنع طريقاً جديداً.`] };
}
function advanceRooms() { const time = now(); for (const [roomCode, room] of rooms) { if (time - room.updatedAt > ROOM_TTL) { rooms.delete(roomCode); continue; } if (room.phase === 'scene' && time >= room.deadline) resolve(room, true); if (room.phase === 'reveal' && time >= room.revealUntil) { room.sceneIndex += 1; if (room.sceneIndex >= scenes.length) makeEnding(room); else setScene(room); } } }
setInterval(advanceRooms, 300).unref();

function send(res, status, body) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); }
function readJson(req) { return new Promise((resolve, reject) => { let text = ''; req.on('data', chunk => { text += chunk; if (text.length > 20_000) req.destroy(); }); req.on('end', () => { try { resolve(text ? JSON.parse(text) : {}); } catch { reject(new Error('بيانات غير صالحة.')); } }); req.on('error', reject); }); }
async function api(req, res, url) {
  const body = req.method === 'POST' ? await readJson(req) : Object.fromEntries(url.searchParams);
  if (req.method === 'POST' && url.pathname === '/api/create') { let roomCode; do { roomCode = code(); } while (rooms.has(roomCode)); const session = token(); const room = { code: roomCode, createdAt: now(), updatedAt: now(), players: [{ name: cleanName(body.name), session, isHost: true }], phase: 'lobby', sceneIndex: 0, path: [], decisions: [], answers: {} }; rooms.set(roomCode, room); return send(res, 201, { ...toPublic(room, session), session }); }
  if (req.method === 'POST' && url.pathname === '/api/join') { const room = rooms.get(String(body.code || '').trim().toUpperCase()); if (!room) return send(res, 404, { ok: false, error: 'لم نجد هذه الغرفة. تأكد من الرمز.' }); if (room.phase !== 'lobby') return send(res, 409, { ok: false, error: 'بدأت القصة بالفعل، أنشئوا غرفة جديدة.' }); if (room.players.length >= 2) return send(res, 409, { ok: false, error: 'الغرفة مكتملة.' }); const session = token(); room.players.push({ name: cleanName(body.name), session, isHost: false }); room.updatedAt = now(); return send(res, 200, { ...toPublic(room, session), session }); }
  if (req.method === 'POST' && url.pathname === '/api/start') { const room = rooms.get(String(body.code || '').toUpperCase()); const player = validSession(room, body.session); if (!player || !player.isHost) return send(res, 403, { ok: false, error: 'فقط منشئ الغرفة يستطيع البدء.' }); if (room.players.length !== 2) return send(res, 409, { ok: false, error: 'نحتاج لاعبين قبل البدء.' }); if (room.phase !== 'lobby') return send(res, 409, { ok: false, error: 'اللعبة بدأت بالفعل.' }); room.sceneIndex = 0; room.path = []; room.decisions = []; setScene(room); room.updatedAt = now(); return send(res, 200, toPublic(room, body.session)); }
  if (req.method === 'POST' && url.pathname === '/api/choose') { const room = rooms.get(String(body.code || '').toUpperCase()); const player = validSession(room, body.session); if (!player) return send(res, 403, { ok: false, error: 'انتهت جلستك، ادخل الغرفة من جديد.' }); if (room.phase !== 'scene') return send(res, 409, { ok: false, error: 'انتظرا المشهد التالي.' }); if (Number(body.sceneIndex) !== room.sceneIndex) return send(res, 409, { ok: false, error: 'تغير المشهد، اختارا من جديد.' }); if (now() >= room.deadline) { resolve(room, true); return send(res, 409, { ok: false, error: 'انتهى الوقت.' }); } const selected = currentScene(room).choices.some(choice => choice.id === body.choice); if (!selected) return send(res, 400, { ok: false, error: 'هذا الاختيار غير متاح.' }); if (room.answers[player.session]) return send(res, 409, { ok: false, error: 'تم تسجيل قرارك بالفعل.' }); room.answers[player.session] = body.choice; room.updatedAt = now(); if (Object.keys(room.answers).length === 2) resolve(room, false); return send(res, 200, toPublic(room, body.session)); }
  if (req.method === 'GET' && url.pathname === '/api/state') { const room = rooms.get(String(body.code || '').toUpperCase()); const player = validSession(room, body.session); if (!player) return send(res, 404, { ok: false, error: 'الغرفة غير موجودة أو انتهت الجلسة.' }); room.updatedAt = now(); return send(res, 200, toPublic(room, body.session)); }
  if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true, rooms: rooms.size });
  send(res, 404, { ok: false, error: 'الطلب غير معروف.' });
}
function staticFile(req, res, url) { const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\/+/, ''); const safe = path.normalize(relative).replace(/^(\.\.[\\/])+/, ''); const file = path.join(ROOT, safe); if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); } const types = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.ico': 'image/x-icon' }; fs.readFile(file, (error, data) => { if (error) { res.writeHead(error.code === 'ENOENT' ? 404 : 500); return res.end('Not found'); } res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' }); res.end(data); }); }
const server = http.createServer(async (req, res) => { const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`); try { if (url.pathname.startsWith('/api/')) return await api(req, res, url); if (req.method === 'GET') return staticFile(req, res, url); res.writeHead(405).end(); } catch (error) { console.error(error); send(res, 400, { ok: false, error: error.message || 'حدث خطأ في الخادم.' }); } });
server.listen(PORT, '0.0.0.0', () => { const lan = Object.values(os.networkInterfaces()).flat().find(item => item && item.family === 'IPv4' && !item.internal); console.log(`\n  أصداء النور تعمل الآن\n  على هذا الجهاز: http://localhost:${PORT}\n  على نفس الواي فاي: http://${lan ? lan.address : 'YOUR-IP'}:${PORT}\n`); });
