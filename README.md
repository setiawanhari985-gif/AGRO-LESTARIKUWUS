# 🌿 AGRO-LESTARI KUWUS

Aplikasi web deteksi dini penyakit tanaman (cabai, tomat, padi, jagung, sawi) berbasis foto daun:

- **Mode Server AI (default)**: foto dianalisis Gemini melalui backend serverless Vercel — pengunjung tidak perlu API key sama sekali.
- **Mode Key Pribadi (cadangan)**: dipakai otomatis hanya bila server AI tidak tersedia (mis. situs di-host di GitHub Pages tanpa backend) dan pengguna mengisi key sendiri.
- **Mode Offline**: analisis komposisi pigmen daun (hijau/kuning/bercak) sepenuhnya di perangkat, tanpa internet.

## Struktur proyek

```
index.html      Aplikasi (HTML + CSS + JS)
api/gemini.js   Backend serverless Vercel (proxy AI Gemini)
```

## Cara deploy ke Vercel

1. Push seluruh isi folder ini ke repository GitHub.
2. Ambil API key Gemini gratis: buka https://aistudio.google.com, login akun Google, pilih **Get API key** → buat key baru.
3. Masuk ke https://vercel.com, login dengan GitHub, **Add New → Project**, pilih repository ini, lalu deploy (framework preset: *Other*, tanpa perlu mengubah pengaturan build).
4. Setelah deploy pertama: buka **Settings → Environment Variables**, tambahkan:
   - Name: `GEMINI_API_KEY`
   - Value: key dari langkah 2
   - Environment: Production (dan Preview bila perlu)
5. Tekan **Redeploy** agar environment variable mulai dipakai.

Selesai — setiap pengunjung bisa memakai mode AI langsung tanpa key. Key tidak pernah muncul di kode, browser, maupun GitHub; ia hanya hidup di environment Vercel.

## Uji cepat setelah deploy

Buka situs, foto sebuah daun, tekan analisis. Kartu hasil akan menampilkan "Metode: AI Gemini (Server)" bila backend aktif; jika tertulis metode offline padahal server seharusnya aktif, periksa environment variable dan status deployment di dashboard Vercel.

Uji endpoint langsung (opsional, dari terminal):

```
curl -X POST https://NAMA-PROYEK.vercel.app/api/gemini -H "Content-Type: application/json" -d "{\"imageBase64\":\"\",\"plant\":\"cabai\"}"
```

Respons `400` berarti endpoint hidup (hanya data foto yang kosong); respons `503` berarti `GEMINI_API_KEY` belum diatur.

## Catatan penting

- Endpoint `/api/gemini` membatasi ±12 analisis per menit per IP sebagai pengaman dasar; kuota API Gemini itu sendiri berlaku terpisah sesuai akun Anda (tier gratis cukup untuk skala sekolah/komunitas kecil).
- Mode offline tetap tersedia sebagai fallback sehingga aplikasi tidak pernah gagal total.
- Hasil analisis bersifat estimatif dan edukatif, bukan pengganti diagnosis laboratorium.
