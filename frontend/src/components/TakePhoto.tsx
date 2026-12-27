import { useEffect, useRef, useState } from 'react';
import { Modal } from './ui';
import { Icon } from './icons';

/** Takes a photo with the camera of a computer. Phones use their own camera app instead. */
export function TakePhoto({ title, onClose, onPhoto }: { title: string; onClose: () => void; onPhoto: (file: File) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState('');
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);

  useEffect(() => {
    let live = true;
    let stream: MediaStream | null = null;
    (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1920 }, height: { ideal: 1080 }, facingMode: 'environment' } });
        if (!live) return stream.getTracks().forEach((t) => t.stop());
        if (video.current) video.current.srcObject = stream;
      } catch (err) {
        if (live) setError((err as DOMException)?.name === 'NotAllowedError' ? 'The camera is blocked. Allow it in the browser, or choose a file instead.' : 'No camera was found. Choose a file instead.');
      }
    })();
    return () => { live = false; stream?.getTracks().forEach((t) => t.stop()); };
  }, []);
  useEffect(() => () => { if (shot) URL.revokeObjectURL(shot.url); }, [shot]);

  const take = () => {
    const v = video.current!;
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext('2d')!.drawImage(v, 0, 0);
    canvas.toBlob((blob) => { if (blob) setShot({ file: new File([blob], 'photo.jpg', { type: 'image/jpeg' }), url: URL.createObjectURL(blob) }); }, 'image/jpeg', 0.92);
  };

  return (
    <Modal open onClose={onClose} title={title} className="touch"
      footer={shot
        ? <><button type="button" className="btn-secondary" onClick={() => setShot(null)}>Take again</button><button type="button" className="btn-primary" onClick={() => onPhoto(shot.file)}>Use this photo</button></>
        : <><button type="button" className="btn-secondary" onClick={onClose}>Cancel</button><button type="button" className="btn-primary" disabled={!ready} onClick={take}><Icon name="camera" size={18} /> Take photo</button></>}>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      {/* The camera keeps running behind the picture, so "Take again" is instant. */}
      <video ref={video} autoPlay playsInline muted onLoadedMetadata={() => setReady(true)} className={shot || error ? 'hidden' : 'aspect-video w-full rounded-lg bg-ink-900 object-contain'} />
      {shot && <img src={shot.url} alt="The photo you took" className="aspect-video w-full rounded-lg bg-ink-900 object-contain" />}
    </Modal>
  );
}
