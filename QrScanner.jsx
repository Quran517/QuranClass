import { useEffect, useRef, useState } from 'react';

// Camera scanner for the student QR code and the barcode on ID cards.
// Calls onScan(text) for each new code read.
export default function QrScanner({ onScan, result }) {
  const boxId = useRef('qr-reader-' + Math.random().toString(36).slice(2)).current;
  const scanner = useRef(null);
  const last = useRef({ text: '', at: 0 });
  const cb = useRef(onScan);
  const [err, setErr] = useState('');
  const [ready, setReady] = useState(false);
  cb.current = onScan;

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const { Html5Qrcode, Html5QrcodeSupportedFormats: F } = await import('html5-qrcode');
        if (cancelled) return;
        const s = new Html5Qrcode(boxId, {
          formatsToSupport: [F.QR_CODE, F.CODE_128],
          // Uses the phone's built-in fast scanner when available (Android Chrome).
          experimentalFeatures: { useBarCodeDetectorIfSupported: true },
          verbose: false,
        });
        scanner.current = s;
        const onRead = (text) => {
          const now = Date.now();
          if (text === last.current.text && now - last.current.at < 4000) return;
          last.current = { text, at: now };
          cb.current(text);
        };
        const config = {
          fps: 15,
          // Large, wide scan area (90% of the view) so both the square QR code and the long barcode fit.
          qrbox: (w, h) => ({ width: Math.max(Math.floor(w * 0.9), 160), height: Math.max(Math.floor(Math.min(h * 0.6, w * 0.7)), 120) }),
          videoConstraints: {
            facingMode: 'environment',
            width: { ideal: 1280 },
            height: { ideal: 720 },
            advanced: [{ focusMode: 'continuous' }],
          },
        };
        try {
          await s.start({ facingMode: 'environment' }, config, onRead, () => {});
        } catch (first) {
          // Some phones reject the HD settings; fall back to the basic camera.
          delete config.videoConstraints;
          await s.start({ facingMode: 'environment' }, config, onRead, () => {});
        }
        if (cancelled) s.stop().catch(() => {});
        else setReady(true);
      } catch (e) {
        setErr(
          String(e).includes('Permission') || String(e).includes('NotAllowed')
            ? 'Camera permission was denied. Allow camera access for this site in your browser settings and try again.'
            : 'Could not start the camera: ' + (e?.message || e)
        );
      }
    })();
    return () => {
      cancelled = true;
      const s = scanner.current;
      if (s) s.stop().then(() => s.clear()).catch(() => {});
    };
  }, [boxId]);

  // big ✓ ACCEPTED / ✗ NOT ACCEPTED on the camera for 1.8 s after each scan
  const [flash, setFlash] = useState(null);
  useEffect(() => {
    if (!result?.at || Date.now() - result.at > 3000) return undefined;
    setFlash(result);
    const t = setTimeout(() => setFlash(null), 1800);
    return () => clearTimeout(t);
  }, [result?.at]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="scanner">
      <div className="scanner-box">
        <div id={boxId} className="scanner-view" />
        {flash && (
          <div className={`scan-flash ${flash.kind === 'ok' ? 'ok' : flash.kind === 'repeat' ? 'repeat' : 'bad'}`}>
            <b>{flash.kind === 'ok' ? '✓ ACCEPTED' : flash.kind === 'repeat' ? '✓ ALREADY MARKED' : '✗ NOT ACCEPTED'}</b>
            <span>{String(flash.text || '').split(' — ')[0]}</span>
          </div>
        )}
      </div>
      {ready && <p className="small muted scan-tip">Hold the card 15–25 cm away, in good light. The QR code or the barcode both work.</p>}
      {err && <p className="error">{err}</p>}
    </div>
  );
}
