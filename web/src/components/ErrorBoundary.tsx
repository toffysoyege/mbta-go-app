// Keeps one broken panel from blanking the whole app (and the map with it):
// React unmounts everything on an uncaught render error. The panel shows a
// short message with Try again instead.

import { Component, type ReactNode } from 'react';

export class ErrorBoundary extends Component<
  { children: ReactNode; label: string },
  { failed: boolean }
> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override componentDidCatch(error: unknown): void {
    console.error(`${this.props.label} failed`, error);
  }

  override render(): ReactNode {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" className="space-y-2 p-4 text-sm">
        <p>Something went wrong in {this.props.label}.</p>
        <button
          type="button"
          onClick={() => this.setState({ failed: false })}
          className="h-8 rounded-md border border-border bg-card px-3 text-sm hover:bg-muted"
        >
          Try again
        </button>
      </div>
    );
  }
}
