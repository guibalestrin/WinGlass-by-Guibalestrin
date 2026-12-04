// Credits of this edition.

import { ipc } from "../lib/ipc";

export const AUTHOR = "Guilherme Balestrin";

// lucide-react ships no brand marks, so these two are drawn here.
const Instagram = () => (
  <svg width={14} height={14} viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2}>
    <rect x="3" y="3" width="18" height="18" rx="5" />
    <circle cx="12" cy="12" r="4" />
    <circle cx="17.3" cy="6.7" r="1.2" fill="currentColor" stroke="none" />
  </svg>
);
const Linkedin = () => (
  <svg width={14} height={14} viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
    <path d="M4 9h3.6v11H4zM5.8 3.6a2.1 2.1 0 1 1 0 4.2 2.1 2.1 0 0 1 0-4.2zM10 9h3.4v1.6c.6-1 1.9-1.9 3.6-1.9 2.9 0 3.5 1.9 3.5 4.4V20h-3.6v-6c0-1.3-.2-2.4-1.6-2.4-1.5 0-1.7 1.1-1.7 2.5V20H10z" />
  </svg>
);

const LINKS = [
  { label: "@guibalestrin", url: "https://www.instagram.com/guibalestrin/", Icon: Instagram },
  { label: "LinkedIn", url: "https://www.linkedin.com/in/guibalestrin/", Icon: Linkedin },
];

export function CreditLinks() {
  return (
    <div className="flex flex-wrap items-center gap-2">
      {LINKS.map(({ label, url, Icon }) => (
        <button
          key={url}
          type="button"
          title={url}
          className="lgw-choice lb-focus flex items-center gap-1.5 rounded-full px-3 py-1.5 text-[12px] font-semibold"
          onClick={() => void ipc.openTarget(url).catch(() => undefined)}
        >
          <Icon />
          {label}
        </button>
      ))}
    </div>
  );
}
