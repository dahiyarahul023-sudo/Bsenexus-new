import { useEffect, useRef, useState } from 'react';
import { avatarAssetPath, avatarIdFromPhotoURL } from '../../config/avatars';
/** Shared rendering for account photos, original characters and safe initials fallback. */
export function UserAvatar({ photoURL, name = 'User', size = 40, className = '', decorative = false, replayable = false }: {
  photoURL?: string | null; name?: string; size?: number; className?: string; decorative?: boolean; replayable?: boolean;
}) {
  const id = avatarIdFromPhotoURL(photoURL);
  const [failedURL, setFailedURL] = useState<string | null>(null);
  const showImage = Boolean(photoURL && failedURL !== photoURL);
  const avatarRef = useRef<HTMLSpanElement>(null);
  const animationRef = useRef<Animation | null>(null);
  const interactive = Boolean(replayable && id && showImage);
  useEffect(() => () => animationRef.current?.cancel(), [photoURL]);
  function replay() {
    const node = avatarRef.current?.querySelector('img');
    if (!node || typeof node.animate !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    animationRef.current?.cancel();
    animationRef.current = node.animate([
      { transform: 'none' },
      { transform: 'translateY(-2px) rotate(-7deg) scale(1.06)', offset: .30 },
      { transform: 'rotate(4deg) scale(1.03)', offset: .65 },
      { transform: 'none' },
    ], { duration: 420, easing: 'cubic-bezier(.22,.68,.3,1)' });
  }
  const artwork = <span ref={avatarRef} className={`user-avatar ${id ? 'user-avatar-character' : 'user-avatar-photo'} ${className}`}
    style={{ width: size, height: size }} aria-hidden={decorative || interactive || undefined}>
    {showImage ? <img src={id ? avatarAssetPath(id, size <= 48 ? 96 : size <= 128 ? 256 : 512) : photoURL!}
      srcSet={id ? `${avatarAssetPath(id, 96)} 96w, ${avatarAssetPath(id, 256)} 256w, ${avatarAssetPath(id)} 512w` : undefined}
      sizes={id ? `${size}px` : undefined} width={size} height={size} alt={decorative || interactive ? '' : `Avatar for ${name}`}
      decoding="async" referrerPolicy="no-referrer" onError={() => setFailedURL(photoURL || null)} />
      : <span className="user-avatar-initial" aria-label={decorative ? undefined : `Avatar for ${name}`}>{name.trim().charAt(0).toUpperCase() || 'U'}</span>}
  </span>;
  return interactive ? <button type="button" className="avatar-replay" onClick={replay}
    aria-label={`Animate avatar for ${name}`}>{artwork}</button> : artwork;
}
