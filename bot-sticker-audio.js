/**
 * BOT DE STICKERS CON AUDIO PARA WHATSAPP
 * Funciona mediante vinculación por código de 8 dígitos
 */

const {
    default: makeWASocket,
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion,
    downloadMediaMessage,
    Browsers
} = require('@whiskeysockets/baileys');
const pino = require('pino');
const express = require('express');
const ffmpeg = require('fluent-ffmpeg');
const ffmpegInstaller = require('@ffmpeg-installer/ffmpeg');
const fs = require('fs');
const path = require('path');

ffmpeg.setFfmpegPath(ffmpegInstaller.path);

const app = express();
const PORT = process.env.PORT || 3000;

let pairingCodeActual = 'Generando código...';
let estadoConexion = 'Iniciando...';
let pidiendoCodigo = false;

app.get('/', (req, res) => {
    res.send(`
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>Bot StickerSound</title>
            <style>
                body { font-family: sans-serif; background: #0b141a; color: #e9edef; display: flex; flex-direction: column; align-items: center; justify-content: center; height: 100vh; margin: 0; text-align: center; padding: 20px; }
                .card { background: #111b21; border: 1px solid #222e35; padding: 24px; border-radius: 20px; max-width: 400px; width: 100%; }
                .code { font-size: 28px; font-weight: bold; letter-spacing: 4px; color: #25d366; background: #202c33; padding: 14px; border-radius: 12px; margin: 16px 0; }
                p { color: #8696a0; font-size: 14px; line-height: 1.5; }
                button { margin-top: 10px; background: #00a884; color: #111b21; border: none; padding: 10px 16px; border-radius: 10px; font-weight: bold; cursor: pointer; }
            </style>
        </head>
        <body>
            <div class="card">
                <h2>StickerSound Bot</h2>
                <p>Estado: <strong>${estadoConexion}</strong></p>
                <div class="code">${pairingCodeActual}</div>
                <p>Abrí <b>WhatsApp → Dispositivos vinculados → Vincular con el número de teléfono</b> e ingresá este código.</p>
                <button onclick="location.reload()">Actualizar código</button>
            </div>
        </body>
        </html>
    `);
});

app.listen(PORT, () => {
    console.log(`Servidor web activo en puerto ${PORT}`);
});

const tempDir = path.join(__dirname, 'temp');
if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir);

function procesarVideoParaSticker(inputPath, webpPath, audioPath) {
    return new Promise((resolve, reject) => {
        ffmpeg(inputPath)
            .setStartTime('00:00:00')
            .setDuration(5)
            .outputOptions([
                '-vcodec', 'libwebp',
                '-vf', "scale='min(512,iw)':min'(512,ih)':force_original_aspect_ratio=decrease,fps=15, pad=512:512:-1:-1:color=white@0.0, split [a][b]; [a] palettegen=reserve_transparent=on:transparency_color=ffffff [p]; [b][p] paletteuse",
                '-loop', '0',
                '-ss', '00:00:00',
                '-t', '00:00:05',
                '-preset', 'default',
                '-an',
                '-vsync', '0'
            ])
            .save(webpPath)
            .on('end', () => {
                ffmpeg(inputPath)
                    .setDuration(5)
                    .noVideo()
                    .audioCodec('libopus')
                    .audioBitrate('64k')
                    .save(audioPath)
                    .on('end', () => resolve({ hasAudio: true }))
                    .on('error', () => resolve({ hasAudio: false }));
            })
            .on('error', (err) => reject(err));
    });
}

function limpiarNumero(raw) {
    return String(raw || '').replace(/\D/g, '');
}

async function iniciarBot() {
    const { state, saveCreds } = await useMultiFileAuthState('sesion_whatsapp');
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        auth: state,
        browser: ['Ubuntu', 'Chrome', '20.0.04'],
        syncFullHistory: false,
        markOnlineOnConnect: false,
        connectTimeoutMs: 60000,
        defaultQueryTimeoutMs: 60000
    });

    const numeroLimpio = limpiarNumero(process.env.NUMERO_WHATSAPP);
    let codigoSolicitadoEnEsteSocket = false;
    let reconexionProgramada = false;

    async function solicitarCodigoSiCorresponde() {
        if (codigoSolicitadoEnEsteSocket || pidiendoCodigo || sock.authState.creds.registered) {
            return;
        }
        if (!numeroLimpio || numeroLimpio.length < 10) {
            estadoConexion = 'Falta configurar NUMERO_WHATSAPP válido en Render';
            pairingCodeActual = 'SIN NÚMERO';
            return;
        }

        pidiendoCodigo = true;
        codigoSolicitadoEnEsteSocket = true;
        try {
            await new Promise((r) => setTimeout(r, 3500));
            const code = await sock.requestPairingCode(numeroLimpio);
            pairingCodeActual = code?.match(/.{1,4}/g)?.join('-') || code;
            estadoConexion = `Esperando vinculación (${numeroLimpio})`;
            console.log('CÓDIGO DE VINCULACIÓN:', pairingCodeActual);
        } catch (err) {
            console.error('Error pidiendo código:', err?.message || err);
            estadoConexion = 'Reintentando código de vinculación...';
            codigoSolicitadoEnEsteSocket = false;
        } finally {
            pidiendoCodigo = false;
        }
    }

    sock.ev.on('connection.update', (update) => {
        const { connection, lastDisconnect } = update;

        if (connection === 'connecting' && !sock.authState.creds.registered) {
            solicitarCodigoSiCorresponde();
        }

        if (connection === 'close') {
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;

            if (statusCode === 428) {
                estadoConexion = 'WhatsApp cerró sesión previa (428), reconectando...';
            } else {
                estadoConexion = `Reconectando (código ${statusCode || 'n/a'})...`;
            }

            if (shouldReconnect && !reconexionProgramada) {
                reconexionProgramada = true;
                setTimeout(() => {
                    pidiendoCodigo = false;
                    iniciarBot();
                }, 6000);
            } else if (!shouldReconnect) {
                estadoConexion = 'Sesión cerrada. Reiniciá el servicio en Render.';
            }
        } else if (connection === 'open') {
            reconexionProgramada = false;
            estadoConexion = '¡Conectado y listo! Mandá un video con .sticker';
            pairingCodeActual = 'VINCULADO ✅';
        }
    });

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('messages.upsert', async ({ messages }) => {
        const msg = messages[0];
        if (!msg.message) return;

        const chatId = msg.key.remoteJid;
        const videoMsg = msg.message.videoMessage;
        const texto = videoMsg?.caption || msg.message.conversation || '';

        if (videoMsg && texto.toLowerCase().includes('.sticker')) {
            try {
                await sock.sendMessage(chatId, { text: '⏳ Creando sticker con sonido...' }, { quoted: msg });

                const buffer = await downloadMediaMessage(msg, 'buffer', {});
                const id = Date.now();
                const inputPath = path.join(tempDir, `${id}.mp4`);
                const webpPath = path.join(tempDir, `${id}.webp`);
                const audioPath = path.join(tempDir, `${id}.ogg`);

                fs.writeFileSync(inputPath, buffer);
                const { hasAudio } = await procesarVideoParaSticker(inputPath, webpPath, audioPath);

                const payloadSticker = { sticker: fs.readFileSync(webpPath) };
                if (hasAudio && fs.existsSync(audioPath)) {
                    payloadSticker.audio = fs.readFileSync(audioPath);
                    payloadSticker.mimetype = 'audio/ogg; codecs=opus';
                }

                await sock.sendMessage(chatId, payloadSticker, { quoted: msg });

                [inputPath, webpPath, audioPath].forEach(f => {
                    if (fs.existsSync(f)) fs.unlinkSync(f);
                });
            } catch (error) {
                console.error('Error creando sticker:', error);
                await sock.sendMessage(chatId, { text: '❌ Hubo un error procesando ese video.' }, { quoted: msg });
            }
        }
    });
}

iniciarBot();
