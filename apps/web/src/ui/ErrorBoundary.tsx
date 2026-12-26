import { Component, type ReactNode } from 'react';
import { Button } from './Button';

/**
 * Keeps one broken screen from blanking the whole app. React removes
 * everything up to the nearest boundary when a screen throws, or when its
 * code can't be downloaded; this shows what happened and a way back. The
 * page boundary sits inside the shell, so navigation keeps working, and is
 * keyed by page, so opening another page clears it.
 */
export class ErrorBoundary extends Component<
  { scope: 'app' | 'page'; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    const text = (
      <div className="screen-error" role="alert">
        <h2>
          {this.props.scope === 'page'
            ? 'This page stopped working'
            : 'ZamPayroll stopped working'}
        </h2>
        <p>
          Anything you already saved is safe. Reload to carry on. If it happens
          again, check your connection
          {this.props.scope === 'page' ? ', or open another page' : ''}.
        </p>
        <Button onClick={() => window.location.reload()}>Reload</Button>
      </div>
    );
    return this.props.scope === 'app' ? (
      <main className="boot">{text}</main>
    ) : (
      text
    );
  }
}
