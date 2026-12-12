import type { Config } from 'tailwindcss';

export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        paper: {
          ground: '#F6F2EA',
          vellum: '#FAF7F1',
          limestone: '#EDE7DC',
          inset: '#E5DED0',
        },
        ink: {
          primary: '#1C1B19',
          secondary: '#46433D',
          muted: '#69645B',
        },
        pigment: {
          vermilion: '#B23A1A',
          ochre: '#8B5613',
          ultramarine: '#274472',
          verdigris: '#236B5E',
          crimson: '#A92B3A',
        },
      },
      fontFamily: {
        serif: [
          "'Iowan Old Style'",
          "'Palatino Linotype'",
          "'Songti SC'",
          "'STSong'",
          "'Noto Serif CJK SC'",
          'Georgia',
          'serif',
        ],
        sans: [
          "'PingFang SC'",
          "'Hiragino Sans GB'",
          "'Noto Sans SC'",
          "'Inter'",
          'system-ui',
          '-apple-system',
          'sans-serif',
        ],
        mono: [
          "'JetBrains Mono'",
          "'SFMono-Regular'",
          "'Cascadia Code'",
          'ui-monospace',
          'monospace',
        ],
      },
      backdropBlur: { xs: '2px' },
      animation: {
        'slow-spin': 'spin 26s linear infinite',
        'pulse-soft': 'pulseSoft 3.4s ease-in-out infinite',
        drift: 'drift 22s ease-in-out infinite',
        'fade-up': 'fadeUp .5s cubic-bezier(.22,1,.36,1) both',
        shimmer: 'shimmer 2.6s linear infinite',
      },
      keyframes: {
        pulseSoft: {
          '0%,100%': { opacity: '0.55', transform: 'scale(1)' },
          '50%': { opacity: '1', transform: 'scale(1.04)' },
        },
        drift: {
          '0%,100%': { transform: 'translate3d(0,0,0) scale(1)' },
          '33%': { transform: 'translate3d(3%,-2%,0) scale(1.06)' },
          '66%': { transform: 'translate3d(-2%,3%,0) scale(1.03)' },
        },
        fadeUp: {
          from: { opacity: '0', transform: 'translateY(10px)' },
          to: { opacity: '1', transform: 'translateY(0)' },
        },
        shimmer: { from: { backgroundPosition: '200% 0' }, to: { backgroundPosition: '-200% 0' } },
      },
    },
  },
  plugins: [],
} satisfies Config;
