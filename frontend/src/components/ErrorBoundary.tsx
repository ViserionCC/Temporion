import { Component, type ErrorInfo, type ReactNode } from 'react';
import { TriangleAlert } from 'lucide-react';
import { Button } from './ui/button';

interface State {
  error: Error | null;
}

/** Fängt Renderfehler ab und zeigt eine verständliche Meldung statt einer leeren Seite. */
export class ErrorBoundary extends Component<{ children: ReactNode; fallback?: ReactNode }, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('Darstellungsfehler:', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    if (this.props.fallback) return this.props.fallback;
    return (
      <div role="alert" className="mx-auto flex max-w-md flex-col items-center px-6 py-16 text-center">
        <div className="mb-4 flex size-11 items-center justify-center rounded-xl bg-danger-soft text-danger">
          <TriangleAlert className="size-5" />
        </div>
        <h2 className="text-base font-semibold">Diese Ansicht konnte nicht angezeigt werden</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Es ist ein unerwarteter Fehler aufgetreten. Ihre gespeicherten Daten sind davon nicht betroffen.
        </p>
        <div className="mt-5 flex gap-2">
          <Button variant="secondary" onClick={() => this.setState({ error: null })}>Erneut versuchen</Button>
          <Button onClick={() => window.location.assign('/')}>Zum Dashboard</Button>
        </div>
      </div>
    );
  }
}
