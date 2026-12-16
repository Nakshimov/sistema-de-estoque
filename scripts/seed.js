'use strict';

/*
  Dados de demonstração para testar a interface.
  Rode apenas em um banco vazio:  npm run seed
  Para recomeçar do zero, apague data/estoque.db e rode de novo.
*/

const store = require('../src/db');

const existing = store.listProducts();
if (existing.length || store.listCategories().length) {
  console.log('');
  console.log('  O banco já tem dados. Nada foi alterado.');
  console.log(`  Banco: ${store.DB_PATH}`);
  console.log('  Para criar os dados de demonstração em um banco novo, apague o arquivo acima e rode npm run seed.');
  console.log('');
  process.exit(0);
}

const CATEGORIES = [
  { name: 'Bebidas', color: '#2f6570' },
  { name: 'Limpeza', color: '#2f6b4f' },
  { name: 'Escritório', color: '#46518c' },
  { name: 'Ferramentas', color: '#b4553a' },
  { name: 'Alimentos', color: '#a8791f' },
];

const PRODUCTS = [
  { name: 'Café torrado 500 g', category: 'Alimentos', unit: 'un', min: 15, barcode: '7896005800011', final: 12 },
  { name: 'Açúcar refinado 1 kg', category: 'Alimentos', unit: 'un', min: 20, barcode: '7896005800028', final: 34 },
  { name: 'Arroz branco 5 kg', category: 'Alimentos', unit: 'un', min: 8, barcode: '7896005800035', final: 26 },
  { name: 'Feijão carioca 1 kg', category: 'Alimentos', unit: 'un', min: 15, barcode: '7896005800042', final: 18 },
  { name: 'Água mineral 500 ml', category: 'Bebidas', unit: 'un', min: 48, barcode: '7896005800059', final: 96 },
  { name: 'Cápsulas de café expresso', category: 'Bebidas', unit: 'cx', min: 10, barcode: '7896005800066', final: 22 },
  { name: 'Suco de laranja 1 L', category: 'Bebidas', unit: 'un', min: 12, barcode: '7896005800073', final: 9 },
  { name: 'Detergente neutro 500 ml', category: 'Limpeza', unit: 'un', min: 20, barcode: '7896005800080', final: 18 },
  { name: 'Sabão em pó 1 kg', category: 'Limpeza', unit: 'un', min: 10, barcode: '7896005800097', final: 31 },
  { name: 'Papel toalha 2 rolos', category: 'Limpeza', unit: 'pct', min: 12, barcode: '7896005800103', final: 14 },
  { name: 'Papel A4 75 g', category: 'Escritório', unit: 'pct', min: 10, barcode: '7896005800110', final: 6 },
  { name: 'Caneta esferográfica azul', category: 'Escritório', unit: 'un', min: 30, barcode: '7896005800127', final: 84 },
  { name: 'Fita adesiva transparente', category: 'Escritório', unit: 'un', min: 10, barcode: '7896005800134', final: 27 },
  { name: 'Luvas de látex', category: 'Ferramentas', unit: 'par', min: 30, barcode: '7896005800141', final: 10 },
  { name: 'Óleo lubrificante 1 L', category: 'Ferramentas', unit: 'L', min: 8, barcode: '7896005800158', final: 7 },
  { name: 'Parafuso sextavado 6 mm', category: 'Ferramentas', unit: 'un', min: 100, barcode: '7896005800165', final: 180 },
];

const PEOPLE = ['Ana Souza', 'Bruno Lima', 'Carla Mendes', 'Diego Alves', 'Elisa Rocha'];
const NOTES_IN = [
  'Compra do fornecedor',
  'Reposição de estoque',
  'Devolução de retirada',
  'Transferência recebida',
];
const NOTES_OUT = [
  'Retirada para uso',
  'Consumo interno',
  'Separação de pedido',
  'Perda / avaria',
];

let seed = 20261215;
function random() {
  seed |= 0;
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function pick(list) {
  return list[Math.floor(random() * list.length)];
}

function dayAt(daysAgo, hour, minute) {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  date.setHours(hour, minute, Math.floor(random() * 60), 0);
  return date;
}

function todayAt(minutesAgo) {
  const date = new Date(Date.now() - minutesAgo * 60000);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  return date < start ? new Date(Date.now() - 60000) : date;
}

console.log('');
console.log('  Criando dados de demonstração…');

// Cria usuário admin se não existir
let adminUser = store.listUsers().find(u => u.role === 'admin');
if (!adminUser) {
  adminUser = store.createUser({
    username: 'admin',
    name: 'Dono',
    role: 'admin',
    password: 'admin123'
  }, { role: 'admin', id: 1 });
  console.log('  Usuário admin criado: admin / admin123');
}

const categoryIds = new Map();
for (const category of CATEGORIES) {
  const created = store.createCategory(category);
  categoryIds.set(created.name, created.id);
}

const tracked = [];

for (const product of PRODUCTS) {
  const created = store.createProduct({
    name: product.name,
    barcode: product.barcode,
    categoryId: categoryIds.get(product.category),
    unit: product.unit,
    minStock: product.min,
    notes: '',
    initialQuantity: 0,
  });

  const initial = product.final;
  store.createMovement(
    {
      productId: created.id,
      userId: adminUser.id,
      kind: 'in',
      quantity: initial,
      note: 'Carga inicial de estoque',
    },
    { occurredAt: dayAt(16, 9, 10).toISOString() }
  );

  tracked.push({ ...product, id: created.id, stock: initial });
}

for (let daysAgo = 13; daysAgo >= 0; daysAgo -= 1) {
  const count = 2 + Math.floor(random() * 2);

  for (let index = 0; index < count; index += 1) {
    const item = pick(tracked);
    const wantsOut = random() < 0.6;
    const kind = wantsOut && item.stock > 1 ? 'out' : 'in';
    const quantity = kind === 'out'
      ? 1 + Math.floor(random() * Math.min(4, item.stock))
      : 2 + Math.floor(random() * 6);

    const date = daysAgo === 0
      ? todayAt(8 + Math.floor(random() * 160))
      : dayAt(daysAgo, 8 + Math.floor(random() * 9), Math.floor(random() * 60));

    store.createMovement(
      {
        productId: item.id,
        userId: adminUser.id,
        kind,
        quantity,
        person: pick(PEOPLE),
        note: kind === 'in' ? pick(NOTES_IN) : pick(NOTES_OUT),
      },
      { occurredAt: date.toISOString() }
    );

    item.stock += kind === 'in' ? quantity : -quantity;
  }
}

for (const item of tracked) {
  // Ajusta apenas os itens de demonstração que devem aparecer abaixo do mínimo.
  if (item.final > item.min) continue;

  const delta = item.final - item.stock;
  if (delta === 0) continue;

  store.createMovement(
    {
      productId: item.id,
      userId: adminUser.id,
      kind: delta > 0 ? 'in' : 'out',
      quantity: Math.abs(delta),
      note: 'Ajuste de inventário',
    },
    { occurredAt: todayAt(3).toISOString() }
  );
}

const summary = store.getBootstrap().summary;
console.log('');
console.log('  Pronto. Dados de demonstração criados.');
console.log(`  ${summary.productCount} produtos · ${summary.categoryCount} categorias · ${summary.movementCount} movimentações`);
console.log(`  ${summary.lowStockCount} produtos abaixo do estoque mínimo`);
console.log(`  Banco: ${store.DB_PATH}`);
console.log('');
