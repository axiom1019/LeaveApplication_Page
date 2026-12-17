/*
 * If a page crashes while drawing, show a short message with a Reload button instead of a blank
 * white screen. Nothing saved is lost: saves go to the server before the page shows them.
 */
import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    console.error('Page crashed', error);
  }
  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div className="centered" role="alert">
        <div className="card" style={{ padding: 24, maxWidth: 420 }}>
          <h2 style={{ marginTop: 0 }}>Something went wrong on this page</h2>
          <p>Your saved work is safe. Reload the page to continue. If it happens again, tell HR what you clicked.</p>
          <button className="btn primary" onClick={() => location.reload()}>
            Reload
          </button>
        </div>
      </div>
    );
  }
}
