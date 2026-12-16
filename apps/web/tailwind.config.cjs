// Tailwind pré-compilado (npm run css -w @envase/web): gera public/css/envase.css a partir
// das classes usadas nas views e no script da tela. Mudou classe? Rode e commite o CSS junto.
// Cores da identidade visual DashZoom.
module.exports = {
  darkMode: 'class',
  content: ['./views/**/*.hbs', './public/js/**/*.js'],
  theme: {
    extend: {
      colors: {
        dz: {
          ciano: '#00CEFB',
          grafite: '#2B313A',
          slate: '#424851',
          bege: '#CAC7BB',
          cinza: '#D7D7D7',
        },
      },
      fontFamily: {
        sans: ['Poppins', 'ui-sans-serif', 'system-ui', 'sans-serif'],
      },
    },
  },
};
