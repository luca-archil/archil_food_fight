"use client";
/** Shown when the server couldn't read the fight list: retries on its own (5 s, then 15 s, 30 s…) and offers a button. */
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import styles from "./site.module.css";

const DELAYS = [5, 15, 30, 60];

export function RetrySoon() {
  const router = useRouter();
  const [attempt, setAttempt] = useState(0);
  const [left, setLeft] = useState(DELAYS[0]);
  const [pending, start] = useTransition();
  const retry = () => start(() => router.refresh());

  useEffect(() => {
    const t = setInterval(() => setLeft((n) => n - 1), 1000);
    return () => clearInterval(t);
  }, [attempt]);
  useEffect(() => {
    if (left > 0) return;
    retry();
    const next = attempt + 1;
    setAttempt(next);
    setLeft(DELAYS[Math.min(next, DELAYS.length - 1)]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [left]);

  return (
    <div className={styles.retry} role="status">
      <p>
        <b>Couldn&rsquo;t load the fights just now.</b> {pending ? "Trying again…" : `Trying again in ${Math.max(left, 0)} s.`}
      </p>
      <button type="button" className={styles.retryBtn} onClick={retry} disabled={pending}>
        Try now
      </button>
    </div>
  );
}
