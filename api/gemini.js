// Serverless Function Vercel: proxy AI Gemini untuk AGRO-LESTARI KUWUS.
// Endpoint: POST /api/gemini  body: { imageBase64, plant }
// API key TIDAK pernah dikirim ke browser: disimpan sebagai environment
// variable GEMINI_API_KEY di pengaturan proyek Vercel.

const ALLOWED_PLANTS = {
    cabai: 'Cabai (Capsicum annuum)',
    tomat: 'Tomat (Solanum lycopersicum)',
    padi: 'Padi (Oryza sativa)',
    jagung: 'Jagung (Zea mays)',
    sawi: 'Sawi / sayuran daun (Brassica juncea)'
};

const MAX_BODY_BYTES = 6 * 1024 * 1024; // batas payload foto ±6MB
const RATE_LIMIT = 12;                  // maksimal analisis per menit per IP
const RATE_WINDOW_MS = 60 * 1000;

// Penghitung sederhana per-instance (serverless bisa berganti instance,
// jadi ini pengaman dasar, bukan kuota absolut).
const buckets = new Map();

const CORS_HEADERS = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400'
};

function json(res, status, payload) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    Object.keys(CORS_HEADERS).forEach(function (k) { res.setHeader(k, CORS_HEADERS[k]); });
    res.status(status).json(payload);
}

function rateLimited(ip) {
    const now = Date.now();
    let b = buckets.get(ip);
    if (!b || now - b.start > RATE_WINDOW_MS) {
        b = { start: now, count: 0 };
        buckets.set(ip, b);
    }
    b.count++;
    return b.count > RATE_LIMIT;
}

function readBody(req) {
    return new Promise(function (resolve, reject) {
        let size = 0;
        const chunks = [];
        req.on('data', function (chunk) {
            size += chunk.length;
            if (size > MAX_BODY_BYTES) {
                reject(new Error('PayloadTooLarge'));
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', function () { resolve(Buffer.concat(chunks).toString('utf8')); });
        req.on('error', reject);
    });
}

async function callGemini(apiKey, imageBase64, plantLabel) {
    const prompt =
        'Kamu adalah ahli fitopatologi (penyakit tanaman) Indonesia. ' +
        'Analisis foto daun tanaman ' + plantLabel + ' pada gambar terlampir. ' +
        'Jawab HANYA dengan JSON valid tanpa penjelasan tambahan, dengan format: ' +
        '{"status":"healthy|yellow|brown","name":"nama diagnosis","cause":"penyebab/patogen",' +
        '"desc":"3-4 kalimat deskripsi gejala yang terlihat pada foto",' +
        '"tips":["langkah pengendalian 1","langkah 2","langkah 3"]}. ' +
        'Jika foto bukan daun tanaman atau tidak jelas, gunakan status "invalid".';

    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey
        },
        body: JSON.stringify({
            contents: [{
                parts: [
                    { text: prompt },
                    { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } }
                ]
            }],
            generationConfig: { temperature: 0.2, maxOutputTokens: 800 }
        })
    });

    if (!res.ok) {
        throw new Error('UpstreamError:' + res.status);
    }
    const data = await res.json();
    const text = (((data.candidates || [])[0] || {}).content || {}).parts
        ? data.candidates[0].content.parts.map(function (p) { return p.text || ''; }).join('')
        : '';
    if (!text) throw new Error('EmptyUpstream');

    const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('BadUpstreamFormat');
    const ai = JSON.parse(match[0]);
    if (!ai || typeof ai.status !== 'string') throw new Error('BadUpstreamJSON');
    return {
        status: ai.status,
        name: typeof ai.name === 'string' ? ai.name : '',
        cause: typeof ai.cause === 'string' ? ai.cause : '',
        desc: typeof ai.desc === 'string' ? ai.desc : '',
        tips: Array.isArray(ai.tips) ? ai.tips.map(String) : []
    };
}

module.exports = async function handler(req, res) {
    if (req.method === 'OPTIONS') {
        Object.keys(CORS_HEADERS).forEach(function (k) { res.setHeader(k, CORS_HEADERS[k]); });
        res.status(204).end();
        return;
    }
    if (req.method !== 'POST') {
        json(res, 405, { ok: false, message: 'Gunakan metode POST.' });
        return;
    }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
        json(res, 503, { ok: false, message: 'Server AI belum dikonfigurasi (GEMINI_API_KEY belum diisi di Vercel).' });
        return;
    }

    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim()
        || req.socket.remoteAddress || 'unknown';
    if (rateLimited(ip)) {
        json(res, 429, { ok: false, message: 'Terlalu banyak analisis dalam satu menit. Tunggu sebentar lalu coba lagi.' });
        return;
    }

    try {
        const raw = await readBody(req);
        let body;
        try { body = JSON.parse(raw); } catch (e) { body = null; }

        const imageBase64 = body && typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
        const plant = body && typeof body.plant === 'string' ? body.plant : '';

        if (!imageBase64 || imageBase64.length < 1000) {
            json(res, 400, { ok: false, message: 'Data foto tidak valid atau kosong.' });
            return;
        }
        if (!Object.prototype.hasOwnProperty.call(ALLOWED_PLANTS, plant)) {
            json(res, 400, { ok: false, message: 'Jenis tanaman tidak dikenali.' });
            return;
        }

        const ai = await callGemini(apiKey, imageBase64, ALLOWED_PLANTS[plant]);
        json(res, 200, { ok: true, ai: ai });
    } catch (err) {
        if (err && err.message === 'PayloadTooLarge') {
            json(res, 413, { ok: false, message: 'Foto terlalu besar. Coba ambil ulang dengan resolusi lebih kecil.' });
            return;
        }
        console.error('gemini proxy error:', err && err.message);
        json(res, 502, { ok: false, message: 'Server AI gagal memproses analisis. Coba beberapa saat lagi.' });
    }
};
