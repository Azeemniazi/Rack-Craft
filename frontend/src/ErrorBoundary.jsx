import React from 'react';

export class Hall3DBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    if (!this.state.error) return this.props.children;
    const message = this.state.error?.message || 'Unable to initialize the 3D WebGL view.';
    return (
      <div className="hall-error-fallback" role="alert">
        <strong>3D Hall view encountered an error</strong>
        <p>{message}</p>
        <div className="actions">
          {this.props.onSwitch2D && (
            <button type="button" className="primary" onClick={this.props.onSwitch2D}>
              Switch to 2D Blueprint
            </button>
          )}
          <button type="button" className="secondary" onClick={() => this.setState({ error: null })}>
            Retry 3D view
          </button>
          <button type="button" className="secondary" onClick={() => window.location.reload()}>
            Reload page
          </button>
        </div>
      </div>
    );
  }
}

export class AppErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  render() {
    if (!this.state.error) return this.props.children;
    const message = this.state.error?.message || 'An unexpected rendering error occurred.';
    return (
      <div className="app-error-screen" role="alert">
        <div className="panel app-error-card">
          <span className="eyebrow">Recovery mode</span>
          <h1>RackCraft hit a rendering error</h1>
          <p>{message}</p>
          <div className="actions">
            <button type="button" className="primary" onClick={() => window.location.reload()}>
              Reload RackCraft
            </button>
          </div>
        </div>
      </div>
    );
  }
}
