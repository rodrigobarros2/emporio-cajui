import type { products } from './schema.js';

type NewProduct = typeof products.$inferInsert;

/** Catálogo inicial: produtos regionais do Piauí. */
export const seedProducts: NewProduct[] = [
  {
    slug: 'cajuina-cristalina-500ml',
    name: 'Cajuína cristalina 500 ml',
    description:
      'Suco de caju clarificado e cozido na garrafa, sem açúcar e sem álcool. Patrimônio cultural do Piauí.',
    category: 'Bebidas',
    priceCents: 1490,
    imageUrl: '/produtos/cajuina-cristalina-500ml.svg',
    accentColor: '#E8A33D',
  },
  {
    slug: 'castanha-de-caju-torrada-250g',
    name: 'Castanha de caju torrada 250 g',
    description: 'Castanhas inteiras, torradas e levemente salgadas, embaladas a vácuo.',
    category: 'Castanhas',
    priceCents: 3290,
    imageUrl: '/produtos/castanha-de-caju-torrada-250g.svg',
    accentColor: '#C98A4B',
  },
  {
    slug: 'doce-de-buriti-400g',
    name: 'Doce de buriti 400 g',
    description: 'Doce em barra feito da polpa do buriti, na tradicional caixinha de talo da palmeira.',
    category: 'Doces',
    priceCents: 2190,
    imageUrl: '/produtos/doce-de-buriti-400g.svg',
    accentColor: '#D9772B',
  },
  {
    slug: 'rapadura-batida-com-coco-300g',
    name: 'Rapadura batida com coco 300 g',
    description: 'Rapadura macia, batida no tacho de cobre e misturada com coco fresco ralado.',
    category: 'Doces',
    priceCents: 1290,
    imageUrl: '/produtos/rapadura-batida-com-coco-300g.svg',
    accentColor: '#8C5A2B',
  },
  {
    slug: 'mel-de-abelha-jandaira-250g',
    name: 'Mel de abelha jandaíra 250 g',
    description: 'Mel de abelha nativa sem ferrão, mais fluido e levemente ácido. Produção de pequenos meliponicultores.',
    category: 'Mel',
    priceCents: 5490,
    imageUrl: '/produtos/mel-de-abelha-jandaira-250g.svg',
    accentColor: '#E0B437',
  },
  {
    slug: 'pacoca-de-carne-de-sol-300g',
    name: 'Paçoca de carne de sol 300 g',
    description: 'Carne de sol pilada com farinha de mandioca e cebola roxa, pronta para servir.',
    category: 'Salgados',
    priceCents: 3890,
    imageUrl: '/produtos/pacoca-de-carne-de-sol-300g.svg',
    accentColor: '#A8452F',
  },
  {
    slug: 'farinha-de-mandioca-dagua-1kg',
    name: "Farinha de mandioca d'água 1 kg",
    description: 'Farinha amarela, torrada em forno de barro, crocante e de sabor levemente azedo.',
    category: 'Mercearia',
    priceCents: 1690,
    imageUrl: '/produtos/farinha-de-mandioca-dagua-1kg.svg',
    accentColor: '#D8B25A',
  },
  {
    slug: 'licor-de-jenipapo-375ml',
    name: 'Licor de jenipapo 375 ml',
    description: 'Licor artesanal curtido por seis meses. Venda permitida apenas para maiores de 18 anos.',
    category: 'Bebidas',
    priceCents: 4590,
    imageUrl: '/produtos/licor-de-jenipapo-375ml.svg',
    accentColor: '#6E4A7E',
  },
  {
    slug: 'cesta-sabores-do-piaui',
    name: 'Cesta Sabores do Piauí',
    description: 'Cajuína, castanha, doce de buriti, rapadura e farinha em uma cesta de palha de carnaúba.',
    category: 'Cestas',
    priceCents: 11990,
    imageUrl: '/produtos/cesta-sabores-do-piaui.svg',
    accentColor: '#5C8A4E',
  },
];
