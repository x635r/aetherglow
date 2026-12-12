import { Component, StrictMode, type ErrorInfo, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import './styles/index.css';

interface ErrorBoundaryState {
  hasError: boolean;
  message: string;
}

class AppErrorBoundary extends Component<{ children: ReactNode }, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message = error instanceof Error ? error.message : String(error ?? '未知运行时异常');
    return { hasError: true, message };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[AetherGlow] Uncaught render error:', error, info.componentStack);
  }

  handleClearAndReload = () => {
    try {
      window.localStorage.clear();
      window.sessionStorage.clear();
    } catch {
      // ignore storage errors in private mode
    }
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="app-shell grain flex min-h-screen items-center justify-center px-4 py-12 text-[#1C1B19]">
          <div className="atlas-plate double-rule-top relative z-10 w-full max-w-md p-6 pt-7 sm:p-7 sm:pt-8">
            <div className="atlas-kicker mb-2 text-[#A92B3A]">ERRATUM · RUNTIME FAULT</div>
            <div className="flex items-center gap-3">
              <span className="grid h-7 w-7 shrink-0 place-items-center rounded-[2px] border border-[#A92B3A] bg-[#A92B3A]/10 font-mono text-sm font-bold text-[#A92B3A]">
                !
              </span>
              <h1 className="bento-title text-[18px] text-[#1C1B19]">页面渲染遇到异常</h1>
            </div>
            <p className="mt-3 text-[13px] leading-relaxed text-[#46433D]">
              AetherGlow 在渲染当前预测数据时发生错误，可能是本地缓存状态异常或数据格式不完整所致。
            </p>
            {this.state.message && (
              <pre className="num mt-3.5 max-h-28 overflow-auto rounded-[2px] border border-[#1C1B19]/20 bg-[#EDE7DC] p-2.5 text-[11.5px] text-[#A92B3A] break-anywhere whitespace-pre-wrap">
                {this.state.message}
              </pre>
            )}
            <div className="mt-5 flex flex-wrap items-center gap-2.5 border-t border-[#1C1B19]/15 pt-4">
              <button
                type="button"
                onClick={this.handleClearAndReload}
                className="inline-flex items-center justify-center rounded-[2px] border border-[#1C1B19] bg-[#1C1B19] px-3.5 py-2 text-[12.5px] font-medium text-[#FAF7F1] transition-colors hover:border-[#A92B3A] hover:bg-[#A92B3A]"
              >
                清除缓存并刷新
              </button>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="btn-ghost text-[#46433D]"
              >
                仅刷新页面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');

createRoot(root).render(
  <StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </StrictMode>,
);
