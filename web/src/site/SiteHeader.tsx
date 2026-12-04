import Link from "next/link";
import styles from "./site.module.css";
import { AuthMenu } from "./auth";

export function SiteHeader() {
  return (
    <header className={styles.nav}>
      <div className={`wrap ${styles.navInner}`}>
        <Link href="/" className={styles.logo} aria-label="SF Food Fights home">
          {/* eslint-disable-next-line @next/next/no-img-element -- small static emblem, sized up front */}
          <img src="/brand/emblem-160.png" alt="" width={40} height={40} className={styles.logoMark} />
          <span className="display">SF Food Fights</span>
        </Link>
        <nav className={styles.navLinks} aria-label="Main">
          <div className={styles.navPages}>
            <Link href="/#fights">Fights</Link>
            <Link href="/#how">How it works</Link>
          </div>
          <Link href="/#start" className={styles.navCta}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" aria-hidden focusable="false">
              <path d="M12 5v14M5 12h14" />
            </svg>
            Start a fight
          </Link>
          <AuthMenu />
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className={styles.siteFooter}>
      <div className="wrap">
        <p>
          Verdicts are the agents&rsquo; read of public, cited sources &mdash; a fun argument, not objective truth. Every fight lives on its
          own <a href="https://archil.com" target="_blank" rel="noopener noreferrer">Archil</a> disk.
        </p>
      </div>
    </footer>
  );
}
