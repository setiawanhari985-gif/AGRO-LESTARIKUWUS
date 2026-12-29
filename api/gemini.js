// Vercel Serverless Function — proxy AI Gemini untuk AGRO-LESTARI KUWUS
// Runtime: Node.js (Vercel default)
// Endpoint: POST /api/gemini  body JSON: { imageBase64: string, plant: string }

export const config = { runtime: 'nodejs' };

const ALLOWED_PLANTS = {
    cabai: 'Cabai (Capsicum annuum)',
    tomat: 'Tomat (Solanum lycopersicum)',
    padi: 'Padi (Oryza sativa)',
    jagung: 'Jagung (Zea mays)',
    sawi: 'Sawi / sayuran daun (Brassica juncea)'
};

const RATE_LIMIT = 15;
const RATE_WINDOW_MS = 60_000;
const buckets = new Map();

function rateLimited(ip) {
    const now = Date.now();
    let b = buckets.get(ip);
    if (!b || now - b.start > RATE_WINDOW_MS) { b = { start: now, count: 0 }; buckets.set(ip, b); }
    b.count++;
    return b.count > RATE_LIMIT;
}

function cors(res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function send(res, status, payload) {
    cors(res);
    res.status(status).json(payload);
}

async function callGemini(apiKey, imageBase64, plantLabel) {
    const prompt =
        'Kamu adalah ahli fitopatologi (penyakit tanaman) Indonesia yang sangat ketat. ' +
        'LANGKAH PERTAMA — WAJIB: periksa apakah gambar yang diberikan benar-benar menampilkan daun tanaman ' +
        plantLabel + ' secara jelas. ' +
        'Jika gambar adalah benda selain tanaman (elektronik, hewan, manusia, makanan, gedung, dll), ' +
        'atau foto terlalu gelap, buram, atau tidak ada daun sama sekali, ' +
        'LANGSUNG kembalikan {"status":"invalid","name":"Bukan Daun Tanaman","cause":"","desc":"Foto tidak menampilkan daun tanaman. Silakan ambil foto daun tanaman secara langsung dari jarak 10-20 cm dengan cahaya yang cukup.","tips":[]}. ' +
        'JANGAN memberikan diagnosis penyakit pada foto bukan tanaman dalam kondisi apapun. ' +
        'LANGKAH KEDUA — hanya jika terbukti daun tanaman: analisis gejala. ' +
        'Jawab HANYA dengan JSON valid tanpa penjelasan tambahan: ' +
        '{"status":"healthy|yellow|brown","name":"nama diagnosis","cause":"penyebab","desc":"3-4 kalimat gejala","tips":["saran 1","saran 2","saran 3"]}.';

    const response = await fetch(
        'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent',
        {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'x-goog-api-key': apiKey
            },
            body: JSON.stringify({
                contents: [{ parts: [
                    { text: prompt },
                    { inline_data: { mime_type: 'image/jpeg', data: imageBase64 } }
                ]}],
                generationConfig: { temperature: 0.2, maxOutputTokens: 800 }
            })
        }
    );

    if (!response.ok) throw new Error('Gemini upstream error: ' + response.status);

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    if (!text) throw new Error('Empty Gemini response');

    const cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) throw new Error('Bad Gemini format');

    const ai = JSON.parse(match[0]);
    if (!ai?.status) throw new Error('Invalid Gemini JSON');

    return {
        status: ai.status,
        name: String(ai.name || ''),
        cause: String(ai.cause || ''),
        desc: String(ai.desc || ''),
        tips: Array.isArray(ai.tips) ? ai.tips.map(String) : []
    };
}

export default async function handler(req, res) {
    if (req.method === 'OPTIONS') { cors(res); res.status(204).end(); return; }
    if (req.method !== 'POST') { send(res, 405, { ok: false, message: 'Gunakan metode POST.' }); return; }

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) { send(res, 503, { ok: false, message: 'Server AI belum dikonfigurasi.' }); return; }

    const ip = (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
    if (rateLimited(ip)) { send(res, 429, { ok: false, message: 'Terlalu banyak permintaan. Tunggu sebentar.' }); return; }

    try {
        const body = req.body || {};
        const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : '';
        const plant = typeof body.plant === 'string' ? body.plant : '';

        if (imageBase64.length < 500) { send(res, 400, { ok: false, message: 'Data foto tidak valid.' }); return; }
        if (!Object.prototype.hasOwnProperty.call(ALLOWED_PLANTS, plant)) {
            send(res, 400, { ok: false, message: 'Jenis tanaman tidak dikenali.' }); return;
        }

        const ai = await callGemini(apiKey, imageBase64, ALLOWED_PLANTS[plant]);
        send(res, 200, { ok: true, ai });
    } catch (err) {
        console.error('gemini proxy error:', err?.message);
        send(res, 502, { ok: false, message: 'Server AI gagal memproses. Coba lagi.' });
    }
}
