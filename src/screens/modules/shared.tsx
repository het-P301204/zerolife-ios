import { useEffect, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { attachmentUrl } from '../../data/backend';
import { store } from '../../data/store';

/** Private attachment thumbnail: local blob first, otherwise a short-lived signed URL. */
export function AttachmentImage({ id, size = 64 }: { id: string; size?: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    let made: string | null = null;
    (async () => {
      try {
        const db = store.db;
        const local = db ? ((await db.get('blobs', id)) as { blob: Blob } | undefined) : undefined;
        made = local ? URL.createObjectURL(local.blob) : await attachmentUrl(id);
        if (alive) {
          if (made) setUrl(made);
          else setFailed(true);
        }
      } catch {
        if (alive) setFailed(true);
      }
    })();
    return () => {
      alive = false;
      if (made?.startsWith('blob:')) URL.revokeObjectURL(made);
    };
  }, [id]);
  const a = store.get('attachments', id);
  if (a?.mime === 'application/pdf') return <span className="chip ghost">PDF</span>;
  return (
    <div style={{ width: size, height: size, borderRadius: 10, overflow: 'hidden', background: 'rgba(220,195,255,0.06)', display: 'grid', placeItems: 'center', flex: 'none' }}>
      {url ? <img src={url} alt="Private attachment" style={{ width: '100%', height: '100%', objectFit: 'cover' }} /> : failed ? <ImageOff size={16} className="faint" /> : null}
    </div>
  );
}
