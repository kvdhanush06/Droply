import { Link } from 'react-router-dom';
import type { ReactNode } from 'react';
import { Logo } from './Logo';
import { ThemeToggle } from './ThemeToggle';

export function Layout({ children }: { children: ReactNode }) {
  return (
    <div className="app-shell">
      <a href="#main" className="skip-link">
        Skip to content
      </a>
      <header className="app-header">
        <div className="container app-header-inner">
          <Link to="/" className="brand" aria-label="Droply home">
            <Logo />
            Droply
          </Link>
          <div className="header-actions">
            <ThemeToggle />
          </div>
        </div>
      </header>
      {/* tabIndex so the skip link's focus target is programmatically
          focusable in every browser, not just the ones that guess. */}
      <main id="main" tabIndex={-1} className="app-main">
        <div className="container">{children}</div>
      </main>
      <footer className="app-footer">
        <div className="container app-footer-inner">
          <div className="app-footer-copy">
            <span>Files move between devices over WebRTC. Droply does not store transfer payloads.</span>
            <span>Built by Venkata Dhanush Kakarlamudi · <a href="https://allkvd.dev/">AllKVD</a> · <a href="mailto:admin@allkvd.dev">admin@allkvd.dev</a></span>
          </div>
          <nav aria-label="Footer links">
            <Link to="/about">About</Link>
            <Link to="/privacy">Privacy</Link>
            <Link to="/terms">Terms</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
