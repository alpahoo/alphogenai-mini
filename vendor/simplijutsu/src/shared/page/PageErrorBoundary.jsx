import React from 'react';
import { FATAL_FALLBACK } from './pageParts.mjs';

/**
 * Catches an error while the studio renders: shows one plain line instead of a blank
 * page and tells the page (`onFail`), which lifts SimpliGen's loading veil.
 * @extends {React.Component<{t: Function, onFail: (error: unknown) => void, children?: React.ReactNode}, {failed: boolean}>}
 */
export default class PageErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error, info) {
    console.error('SimpliJutsu: the studio could not render', error, info?.componentStack ?? '');
    this.props.onFail(error);
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <p className="sj-fatal" role="alert">
        {this.props.t('page.couldNotOpen', FATAL_FALLBACK)}
      </p>
    );
  }
}
