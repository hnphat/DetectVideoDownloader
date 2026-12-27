/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        surface: {
          950: '#0b0e14',
          900: '#111622',
          850: '#161c2c',
          800: '#1c2438',
          700: '#27314a'
        }
      }
    }
  },
  plugins: []
};
