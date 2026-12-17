// Tailwind pré-compilado (npm run css -w @envase/gestao): gera public/css/gestao.css a partir
// das classes usadas nas views e nos scripts. Mudou classe? Rode e commite o CSS junto.
// Cores e fonte iguais às da plataforma OEE Box (fonte do sistema).
module.exports = {
  darkMode: 'class',
  content: ['./views/**/*.hbs', './public/js/**/*.js'],
  theme: {
    extend: {
      colors: {
        dz: {
          ciano: '#00CEFB',
          // Os tons da plataforma OEE Box (dashzoom.graphite e dashzoom.slate)
          grafite: '#1F2937',
          slate: '#3B4453',
          bege: '#CAC7BB',
          cinza: '#D7D7D7',
        },
      },
    },
  },
};
