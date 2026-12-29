// Vercel Serverless Function — proxy AI Gemini untuk AGRO-LESTARI KUWUS
// Body parser Vercel dimatikan (bodyParser: false) karena foto base64 bisa > 1MB default limit.
// Kita baca stream manual dengan batas aman 5MB.

const ALLOWED_PLANTS = {
    cabai: 'Cabai (Capsicum annuum)',
    tomat: 'Tomat (Solanum lycopersicum)',
    padi: 'Padi (Oryza sativa)',
    jagung: 'Jagung (Zea mays)',
    sawi: 'Sawi / sayuran daun (Brassica juncea)',
    cengkeh: 'Cengkeh (Syzygium aromaticum)',
    cokelat: 'Kakao / Cokelat (Theobroma cacao)',
    porang: 'Porang (Amorphophallus muelleri)'
};

const RATE_LIMIT = 15;
const RATE_WINDOW_MS = 60000;
const MAX_BYTES = 5 * 1024 * 1024; // 5MB
const buckets = new Map();

// Matikan body parser bawaan Vercel agar kita bisa baca stream sendiri
module.exports.config = { api: { bodyParser: false } };

function rateLimited(ip) {
    const now = Date.now();
    let b = buckets.get(ip);
    if (!b || now - b.start > RATE_WINDOW_MS) { b = { start: now, count: 0 }; buckets.set(ip, b); }
    b.count++;
    return b.count > RATE_LIMIT;
}

function setCors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function send(res, status, payload) {
    setCors(res);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.status(status).end(JSON.stringify(payload));
}

function readBody(req) {
    return new Promise(function (resolve, reject) {
        const chunks = [];
        let total = 0;
        req.on('data', function (chunk) {
            total += chunk.length;
            if (total > MAX_BYTES) {
                reject(new Error('PayloadTooLarge'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', function () {
            try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
            catch (e) { reject(new Error('JSON parse error: ' + e.message)); }
        });
        req.on('error', reject);
    });
}

async function callGemini(apiKey, imageBase64, plantLabel) {
    const models = [
        'gemini-3.5-flash',
        'gemini-3.6-flash',
        'gemini-2.5-flash'
    ];

    const prompt =
        'Kamu adalah ahli fitopatologi (penyakit tanaman) Indonesia yang sangat ketat. ' +
        'LANGKAH PERTAMA WAJIB: periksa apakah gambar benar-benar menampilkan daun tanaman ' +
        plantLabel + ' secara jelas. ' +
        'Jika gambar adalah benda selain tanaman (elektronik, hewan, manusia, makanan, gedung, layar komputer, dll), ' +
        'atau foto terlalu gelap, buram, atau tidak ada daun sama sekali, ' +
        'kembalikan HANYA: {"status":"invalid","name":"Bukan Daun Tanaman","cause":"","desc":"Foto tidak menampilkan daun tanaman. Silakan foto langsung ke daun dari jarak 10-20 cm.","tips":[]}. ' +
        'Jangan diagnosis benda bukan tanaman. ' +
        'LANGKAH KEDUA hanya jika terbukti ada daun: analisis gejala penyakit. ' +
        'Balas HANYA JSON valid: {"status":"healthy|yellow|brown","name":"nama penyakit","cause":"patogen","desc":"gejala 3-4 kalimat","tips":["saran1","saran2","saran3"]}.';

    let lastErr = null;
    for (const model of models) {
        try {
            const geminiRes = await fetch(
                'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + apiKey,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ parts: [
                            { text: prompt },
                            { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } }
                        ]}],
                        generationConfig: { temperature: 0.2, maxOutputTokens: 800 }
                    })
                }
            );

            // 503 = overload, coba model berikutnya
            if (geminiRes.status === 503) {
                lastErr = new Error('Model ' + model + ' sedang overload (503)');
                continue;
            }

            if (!geminiRes.ok) {
                const errText = await geminiRes.text().catch(function () { return ''; });
                lastErr = new Error('Gemini ' + geminiRes.status + ' (' + model + '): ' + errText.slice(0, 150));
                continue;
            }

            const data = await geminiRes.json();
            const text = (
                data.candidates &&
                data.candidates[0] &&
                data.candidates[0].content &&
                data.candidates[0].content.parts &&
                data.candidates[0].content.parts[0] &&
                data.candidates[0].content.parts[0].text
            ) || '';

            if (!text) { lastErr = new Error('Respons ' + model + ' kosong'); continue; }

            const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
            const match = cleaned.match(/\{[\s\S]*\}/);
            if (!match) { lastErr = new Error('Format JSON tidak ditemukan dari ' + model); continue; }

            const ai = JSON.parse(match[0]);
            if (!ai || typeof ai.status !== 'string') { lastErr = new Error('JSON tidak valid dari ' + model); continue; }

            return {
                status: ai.status,
                name:  typeof ai.name  === 'string' ? ai.name  : '',
                cause: typeof ai.cause === 'string' ? ai.cause : '',
                desc:  typeof ai.desc  === 'string' ? ai.desc  : '',
                tips:  Array.isArray(ai.tips) ? ai.tips.map(String) : []
            };

        } catch (e) {
            lastErr = e;
        }
    }
    throw lastErr || new Error('Semua model Gemini tidak tersedia');
}

async function callGeminiIdentifikasi(apiKey, imageBase64) {
    const prompt =
        'Kamu adalah asisten AI serbaguna yang sangat teliti. ' +
        'Lihat gambar yang diberikan dan identifikasi APA yang ada di foto ini. ' +
        'Bisa berupa tanaman, hewan, buah, benda, makanan, pemandangan, atau apapun. ' +
        'Balas HANYA dengan JSON valid berikut (tanpa penjelasan tambahan): ' +
        '{"kategori":"tanaman|hewan|buah|makanan|benda|manusia|pemandangan|lainnya",' +
        '"nama":"nama umum dalam Bahasa Indonesia",' +
        '"nama_ilmiah":"nama ilmiah jika ada, kosong jika tidak ada",' +
        '"deskripsi":"penjelasan singkat 2-3 kalimat tentang apa ini",' +
        '"manfaat":"manfaat atau kegunaan utamanya dalam 1-2 kalimat",' +
        '"perawatan":"tips perawatan jika tanaman/hewan, atau catatan penting jika benda, dalam 1-2 kalimat"}. ' +
        'Jika foto sangat buram atau tidak bisa diidentifikasi, gunakan kategori "lainnya" dan nama "Tidak dapat diidentifikasi".';

    const models = ['gemini-3.5-flash', 'gemini-3.6-flash', 'gemini-2.5-flash'];
    let lastErr = null;

    for (const model of models) {
        try {
            const geminiRes = await fetch(
                'https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent?key=' + apiKey,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        contents: [{ parts: [
                            { text: prompt },
                            { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } }
                        ]}],
                        generationConfig: { temperature: 0.3, maxOutputTokens: 600 }
                    })
                }
            );
            if (geminiRes.status === 503) { lastErr = new Error('Model ' + model + ' overload'); continue; }
            if (!geminiRes.ok) { lastErr = new Error('HTTP ' + geminiRes.status); continue; }

            const data = await geminiRes.json();
            const text = (data.candidates && data.candidates[0] && data.candidates[0].content &&
                data.candidates[0].content.parts && data.candidates[0].content.parts[0] &&
                data.candidates[0].content.parts[0].text) || '';
            if (!text) { lastErr = new Error('Respons kosong dari ' + model); continue; }

            const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
            const match = cleaned.match(/\{[\s\S]*\}/);
            if (!match) { lastErr = new Error('Format JSON tidak ditemukan'); continue; }

            const r = JSON.parse(match[0]);
            return {
                kategori: typeof r.kategori === 'string' ? r.kategori : 'lainnya',
                nama: typeof r.nama === 'string' ? r.nama : 'Tidak diketahui',
                nama_ilmiah: typeof r.nama_ilmiah === 'string' ? r.nama_ilmiah : '',
                deskripsi: typeof r.deskripsi === 'string' ? r.deskripsi : '',
                manfaat: typeof r.manfaat === 'string' ? r.manfaat : '',
                perawatan: typeof r.perawatan === 'string' ? r.perawatan : ''
            };
        } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error('Semua model tidak tersedia');
}

module.exports = async function handler(req, res) {
    if (req.method === 'OPTIONS') { setCors(res); res.status(204).end(); return; }
    if (req.method !== 'POST')   { send(res, 405, { ok: false, message: 'Method not allowed.' }); return; }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) { send(res, 503, { ok: false, message: 'GEMINI_API_KEY belum dikonfigurasi.' }); return; }

    const ip = ((req.headers['x-forwarded-for'] || '') + '').split(',')[0].trim() || 'unknown';
    if (rateLimited(ip)) { send(res, 429, { ok: false, message: 'Terlalu banyak permintaan. Tunggu 1 menit.' }); return; }

    let body;
    try {
        body = await readBody(req);
    } catch (err) {
        const msg = err && err.message ? err.message : 'read error';
        if (msg === 'PayloadTooLarge') { send(res, 413, { ok: false, message: 'Foto terlalu besar. Gunakan foto dengan resolusi lebih kecil.' }); return; }
        send(res, 400, { ok: false, message: 'Body tidak valid: ' + msg }); return;
    }

    const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
    const plant = typeof body.plant === 'string' ? body.plant.trim() : '';
    const mode = typeof body.mode === 'string' ? body.mode.trim() : 'deteksi';

    if (!imageBase64 || imageBase64.length < 500) { send(res, 400, { ok: false, message: 'Data foto tidak valid atau kosong.' }); return; }

    try {
        if (mode === 'identifikasi') {
            const result = await callGeminiIdentifikasi(apiKey, imageBase64);
            send(res, 200, { ok: true, mode: 'identifikasi', result: result });
        } else {
            if (!Object.prototype.hasOwnProperty.call(ALLOWED_PLANTS, plant)) {
                send(res, 400, { ok: false, message: 'Jenis tanaman tidak dikenali: ' + plant }); return;
            }
            const ai = await callGemini(apiKey, imageBase64, ALLOWED_PLANTS[plant]);
            send(res, 200, { ok: true, mode: 'deteksi', ai: ai });
        }
    } catch (err) {
        const msg = err && err.message ? err.message : 'Unknown error';
        console.error('[gemini-proxy]', msg);
        send(res, 502, { ok: false, message: 'Server AI error: ' + msg });
    }
};
