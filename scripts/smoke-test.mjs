'use strict';

const BASE = process.env.BASE_URL || 'http://localhost:3000';

let passed = 0;
let failed = 0;
let cookieJar = null;

function check(name, condition, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ok   ${name}`);
  } else {
    failed += 1;
    console.log(`  FAIL ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

async function call(path, { method = 'GET', body, cookie } = {}) {
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (cookie) headers['Cookie'] = cookie;
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  // Capture cookies from response
  const setCookie = response.headers.get('set-cookie');
  if (setCookie) {
    cookieJar = setCookie.split(';')[0]; // Take first cookie
  }
  const data = await response.json().catch(() => null);
  return { status: response.status, data, cookie: cookieJar };
}

async function fetchRaw(path, { cookie } = {}) {
  const headers = {};
  if (cookie) headers['Cookie'] = cookie;
  const response = await fetch(`${BASE}${path}`, { headers });
  const bytes = Buffer.from(await response.arrayBuffer());
  return {
    status: response.status,
    headers: response.headers,
    bytes,
    text: bytes.toString('utf8'),
  };
}

const suffix = Date.now().toString(36);
const categoryName = `Teste QA ${suffix}`;
const categoryNameVariant = `teste qa ${suffix.toUpperCase()}`;
const secondCategoryName = `Teste QA B ${suffix}`;
const productName = `Produto de teste café ${suffix}`;
const barcode = `99${Date.now()}`;

console.log(`\n  Testando ${BASE}\n`);

// First, login as admin
const login = await call('/api/auth/login', {
  method: 'POST',
  body: { username: 'admin', password: 'admin123' }
});
check('login admin', login.status === 200 && login.data?.user?.role === 'admin');
const authCookie = login.cookie;

const bootstrapNoAuth = await call('/api/bootstrap');
check('bootstrap exige login', bootstrapNoAuth.status === 401 && !bootstrapNoAuth.data?.products);

const bootstrap = await call('/api/bootstrap', { cookie: authCookie });
check('bootstrap responde 200', bootstrap.status === 200);
check('bootstrap traz produtos e resumo', Array.isArray(bootstrap.data?.products) && Boolean(bootstrap.data?.summary));
check('bootstrap não expõe lista de usuários', !('users' in (bootstrap.data || {})));
check(
  'bootstrap informa unidades decimais',
  Array.isArray(bootstrap.data?.decimalUnits)
    && ['kg', 'g', 'L', 'ml', 'm'].every((unit) => bootstrap.data.decimalUnits.includes(unit)),
  JSON.stringify(bootstrap.data?.decimalUnits)
);

const createdCategory = await call('/api/categories', {
  method: 'POST',
  body: { name: categoryName, color: '#2f6570' },
  cookie: authCookie
});
check('cria categoria', createdCategory.status === 201 && createdCategory.data?.id, JSON.stringify(createdCategory.data));

const duplicateCategory = await call('/api/categories', {
  method: 'POST',
  body: { name: categoryNameVariant },
  cookie: authCookie
});
check('bloqueia categoria duplicada sem diferenciar maiúsculas', duplicateCategory.status === 409);

const createdProduct = await call('/api/products', {
  method: 'POST',
  body: {
    name: productName,
    barcode,
    categoryId: createdCategory.data?.id,
    unit: 'cx',
    minStock: 5,
    notes: 'Produto criado pelo teste de fumaça.',
    initialQuantity: 10,
    person: 'QA Automático',
  },
  cookie: authCookie
});
check(
  'cria produto com entrada inicial e estoque 10',
  createdProduct.status === 201 && createdProduct.data?.stock === 10 && createdProduct.data?.category_name === categoryName,
  JSON.stringify(createdProduct.data)
);

const accentQuery = await call('/api/movements?q=cafe&limit=50', { cookie: authCookie });
check(
  'busca do histórico ignora acento (cafe → café)',
  accentQuery.status === 200 && accentQuery.data.items.some((item) => /café/i.test(item.product_name))
);

const duplicateBarcode = await call('/api/products', {
  method: 'POST',
  body: { name: `${productName} clone`, barcode },
  cookie: authCookie
});
check('bloqueia código de barras duplicado', duplicateBarcode.status === 409);

const initialFromSession = await call('/api/products', {
  method: 'POST',
  body: { name: `${productName} sem responsável`, initialQuantity: 2 },
  cookie: authCookie,
});
check(
  'entrada inicial usa o usuário da sessão',
  initialFromSession.status === 201 && initialFromSession.data?.stock === 2,
  JSON.stringify(initialFromSession.data)
);
if (initialFromSession.data?.id) {
  const cleanupInitial = await call(`/api/products/${initialFromSession.data.id}`, { method: 'DELETE', cookie: authCookie });
  check('remove produto da entrada inicial', cleanupInitial.status === 200);
}

const invalidUnit = await call('/api/products', {
  method: 'POST',
  body: { name: `${productName} unidade`, unit: 'saco' },
  cookie: authCookie,
});
check('rejeita unidade inválida', invalidUnit.status === 400);

/* Decimais, ajuste de inventário e cancelamento -------------------------- */

const decimalCategory = await call('/api/categories', {
  method: 'POST',
  body: { name: `Contagem QA ${suffix}`, color: '#4f6b8a' },
  cookie: authCookie,
});
check('cria categoria para produto decimal', decimalCategory.status === 201);

const decimalProductName = `Açúcar QA ${suffix}`;
const decimalProduct = await call('/api/products', {
  method: 'POST',
  body: {
    name: decimalProductName,
    barcode: `98${Date.now()}`,
    categoryId: decimalCategory.data?.id,
    unit: 'kg',
    minStock: 2.5,
    initialQuantity: 1.5,
    notes: 'Produto decimal do teste.',
  },
  cookie: authCookie,
});
check(
  'cria produto decimal (kg) com estoque inicial fracionado',
  decimalProduct.status === 201
    && decimalProduct.data?.stock === 1.5
    && decimalProduct.data?.min_stock === 2.5,
  JSON.stringify(decimalProduct.data)
);

const fractionalInteger = await call('/api/products', {
  method: 'POST',
  body: { name: `Produto fracionado ${suffix}`, unit: 'un', initialQuantity: 1.5 },
  cookie: authCookie,
});
check('rejeita quantidade fracionada em unidade inteira', fractionalInteger.status === 400);

const decimalIn = await call('/api/movements', {
  method: 'POST',
  body: { productId: decimalProduct.data?.id, kind: 'in', quantity: 0.75, note: 'Entrada decimal QA' },
  cookie: authCookie,
});
check('registra entrada decimal (1,5 + 0,75 = 2,25)', decimalIn.status === 201 && decimalIn.data?.stock === 2.25, JSON.stringify(decimalIn.data));

const decimalOut = await call('/api/movements', {
  method: 'POST',
  body: { productId: decimalProduct.data?.id, kind: 'out', quantity: 0.125, note: 'Saída decimal QA' },
  cookie: authCookie,
});
check('registra saída decimal (2,25 − 0,125 = 2,125)', decimalOut.status === 201 && decimalOut.data?.stock === 2.125, JSON.stringify(decimalOut.data));

const tooManyDecimals = await call('/api/movements', {
  method: 'POST',
  body: { productId: decimalProduct.data?.id, kind: 'in', quantity: 1.2345 },
  cookie: authCookie,
});
check('rejeita quantidade com mais de 3 casas decimais', tooManyDecimals.status === 400);

const fractionOnIntegerUnit = await call('/api/movements', {
  method: 'POST',
  body: { productId: createdProduct.data?.id, kind: 'in', quantity: 0.5 },
  cookie: authCookie,
});
check('rejeita fração em movimentação de unidade inteira', fractionOnIntegerUnit.status === 400);

const adjustNoReason = await call('/api/inventory/adjust', {
  method: 'POST',
  body: { productId: decimalProduct.data?.id, countedQuantity: 3.5 },
  cookie: authCookie,
});
check('ajuste exige motivo', adjustNoReason.status === 400);

const adjust = await call('/api/inventory/adjust', {
  method: 'POST',
  body: { productId: decimalProduct.data?.id, countedQuantity: 3.5, reason: 'Contagem mensal QA' },
  cookie: authCookie,
});
check(
  'ajuste de inventário grava delta, contagem e motivo',
  adjust.status === 200
    && adjust.data?.unchanged === false
    && adjust.data?.stock === 3.5
    && adjust.data?.delta === 1.375
    && adjust.data?.movement?.kind === 'adjust'
    && adjust.data?.movement?.counted_quantity === 3.5
    && adjust.data?.movement?.reason === 'Contagem mensal QA',
  JSON.stringify(adjust.data)
);

const adjustSame = await call('/api/inventory/adjust', {
  method: 'POST',
  body: { productId: decimalProduct.data?.id, countedQuantity: 3.5, reason: 'Reconferência QA' },
  cookie: authCookie,
});
check('contagem sem diferença não cria movimentação', adjustSame.status === 200 && adjustSame.data?.unchanged === true && adjustSame.data?.movement === null);

const decimalRenamed = await call(`/api/products/${decimalProduct.data?.id}`, {
  method: 'PATCH',
  body: { minStock: 5 },
  cookie: authCookie,
});
check('atualiza estoque mínimo decimal', decimalRenamed.status === 200 && decimalRenamed.data?.min_stock === 5);

const unitChangeFractional = await call(`/api/products/${decimalProduct.data?.id}`, {
  method: 'PATCH',
  body: { unit: 'un' },
  cookie: authCookie,
});
check(
  'impede trocar para unidade inteira com estoque ou histórico fracionado',
  unitChangeFractional.status === 400,
  `status ${unitChangeFractional.status} ${JSON.stringify(unitChangeFractional.data)}`
);

const bootstrapLow = await call('/api/bootstrap', { cookie: authCookie });
const lowItem = bootstrapLow.data?.summary?.lowStock?.find((item) => item.id === decimalProduct.data?.id);
check(
  'resumo de reposição traz déficit decimal do produto abaixo do mínimo',
  Boolean(lowItem) && lowItem.deficit === 1.5,
  JSON.stringify(lowItem)
);

const exitTooBig = await call('/api/movements', {
  method: 'POST',
  body: { productId: createdProduct.data?.id, kind: 'out', quantity: 11, person: 'QA Automático' },
  cookie: authCookie
});
check('bloqueia saída maior que o estoque', exitTooBig.status === 409);

const validExit = await call('/api/movements', {
  method: 'POST',
  body: {
    productId: createdProduct.data?.id,
    kind: 'out',
    quantity: 4,
    person: 'QA Automático',
    note: 'Saída do teste',
  },
  cookie: authCookie
});
check('registra saída e recalcula estoque', validExit.status === 201 && validExit.data?.stock === 6);

const invalidMovement = await call('/api/movements', {
  method: 'POST',
  body: { productId: createdProduct.data?.id, kind: 'talvez', quantity: 1, person: 'QA' },
  cookie: authCookie
});
check('rejeita tipo de movimentação inválido', invalidMovement.status === 400);

const history = await call(`/api/movements?q=${encodeURIComponent(productName)}&limit=20`, { cookie: authCookie });
const initialMovement = history.data?.items.find((item) => item.note === 'Estoque inicial');
check('histórico encontra a entrada inicial', Boolean(initialMovement));

const deleteInitial = initialMovement
  ? await call(`/api/movements/${initialMovement.id}`, { method: 'DELETE', cookie: authCookie })
  : { status: 0 };
check('impede excluir entrada que deixaria estoque negativo', deleteInitial.status === 409);

const deleteExit = validExit.data?.movement?.id
  ? await call(`/api/movements/${validExit.data.movement.id}`, { method: 'DELETE', body: { reason: 'Cancelamento QA' }, cookie: authCookie })
  : { status: 0 };
check(
  'cancela saída mantendo histórico e devolve estoque',
  deleteExit.status === 200 && deleteExit.data?.cancelled === true && deleteExit.data?.stock === 10 && deleteExit.data?.reason === 'Cancelamento QA',
  JSON.stringify(deleteExit.data)
);

const deleteExitAgain = validExit.data?.movement?.id
  ? await call(`/api/movements/${validExit.data.movement.id}/cancel`, { method: 'POST', body: { reason: 'Duplicado' }, cookie: authCookie })
  : { status: 0 };
check('não cancela movimentação duas vezes', deleteExitAgain.status === 409);

const voidedHistory = await call(`/api/movements?q=${encodeURIComponent(productName)}&status=voided&limit=20`, { cookie: authCookie });
const voidedExit = voidedHistory.data?.items.find((item) => item.id === validExit.data?.movement?.id);
check(
  'histórico de canceladas mostra motivo, autor e data',
  voidedHistory.status === 200 && Boolean(voidedExit?.voided_at) && voidedExit?.void_reason === 'Cancelamento QA' && Boolean(voidedExit?.voided_by_name),
  JSON.stringify(voidedExit)
);

const activeHistory = await call(`/api/movements?q=${encodeURIComponent(productName)}&status=active&limit=20`, { cookie: authCookie });
check(
  'filtro de ativas ignora movimentação cancelada',
  activeHistory.status === 200 && !activeHistory.data.items.some((item) => item.id === validExit.data?.movement?.id)
);

// Permissões e responsável: funcionário movimenta, mas não altera cadastro nem exclui
const employeeUsername = `qa.func.${suffix}`;
const employeePassword = 'SenhaQA123';
const employeeName = 'Funcionário QA';
const createdEmployee = await call('/api/users', {
  method: 'POST',
  body: { username: employeeUsername, name: employeeName, password: employeePassword, role: 'funcionario' },
  cookie: authCookie,
});
check('admin cria usuário funcionário', createdEmployee.status === 201 && Boolean(createdEmployee.data?.id));

const employeeLogin = await call('/api/auth/login', {
  method: 'POST',
  body: { username: employeeUsername, password: employeePassword },
});
check('login funcionário', employeeLogin.status === 200 && employeeLogin.data?.user?.role === 'funcionario');
const employeeCookie = employeeLogin.cookie;

const employeeCategory = await call('/api/categories', {
  method: 'POST',
  body: { name: `Categoria QA func ${suffix}` },
  cookie: employeeCookie,
});
check('funcionário não cria categoria', employeeCategory.status === 403);

const employeeEdit = await call(`/api/products/${createdProduct.data?.id}`, {
  method: 'PATCH',
  body: { name: 'Não deveria editar' },
  cookie: employeeCookie,
});
check('funcionário não edita produto', employeeEdit.status === 403);

const employeeDeleteProduct = await call(`/api/products/${createdProduct.data?.id}`, {
  method: 'DELETE',
  cookie: employeeCookie,
});
check('funcionário não exclui produto', employeeDeleteProduct.status === 403);

const employeeAdjustNoReason = await call('/api/inventory/adjust', {
  method: 'POST',
  body: { productId: createdProduct.data?.id, countedQuantity: 8 },
  cookie: employeeCookie,
});
check('funcionário também precisa informar motivo do ajuste', employeeAdjustNoReason.status === 400);

const employeeAdjust = await call('/api/inventory/adjust', {
  method: 'POST',
  body: { productId: createdProduct.data?.id, countedQuantity: 8, reason: 'Contagem do funcionário QA' },
  cookie: employeeCookie,
});
check(
  'funcionário registra ajuste de inventário',
  employeeAdjust.status === 200
    && employeeAdjust.data?.stock === 8
    && employeeAdjust.data?.delta === -2
    && employeeAdjust.data?.movement?.kind === 'adjust'
    && employeeAdjust.data?.movement?.reason === 'Contagem do funcionário QA',
  JSON.stringify(employeeAdjust.data)
);

const employeeAdjustHistory = await call(`/api/movements?q=${encodeURIComponent(productName)}&kind=adjust&limit=20`, { cookie: authCookie });
const employeeAdjustItem = employeeAdjustHistory.data?.items.find((item) => item.reason === 'Contagem do funcionário QA');
check(
  'ajuste fica registrado com responsável da sessão',
  employeeAdjustItem?.user_name === employeeName && employeeAdjustItem?.counted_quantity === 8,
  JSON.stringify(employeeAdjustItem)
);

if (employeeAdjust.data?.movement?.id) {
  const cancelAdjust = await call(`/api/movements/${employeeAdjust.data.movement.id}/cancel`, {
    method: 'POST',
    body: { reason: 'Ajuste indevido QA' },
    cookie: authCookie,
  });
  check(
    'admin cancela ajuste e o estoque é recalculado',
    cancelAdjust.status === 200 && cancelAdjust.data?.stock === 10 && cancelAdjust.data?.cancelled === true,
    JSON.stringify(cancelAdjust.data)
  );
}

const employeeMovement = await call('/api/movements', {
  method: 'POST',
  body: {
    productId: createdProduct.data?.id,
    kind: 'in',
    quantity: 2,
    person: 'Outra Pessoa',
    note: 'Entrada do funcionário QA',
  },
  cookie: employeeCookie,
});
check('funcionário registra movimentação', employeeMovement.status === 201 && employeeMovement.data?.stock === 12);

const employeeDeleteMovement = await call(`/api/movements/${employeeMovement.data?.movement?.id}`, {
  method: 'DELETE',
  cookie: employeeCookie,
});
check('funcionário não cancela movimentação', employeeDeleteMovement.status === 403);

const employeeCancelDecimal = await call(`/api/movements/${decimalIn.data?.movement?.id}/cancel`, {
  method: 'POST',
  body: { reason: 'Tentativa do funcionário' },
  cookie: employeeCookie,
});
check('funcionário não cancela movimentação pela rota /cancel', employeeCancelDecimal.status === 403);

const employeeHistory = await call(`/api/movements?q=${encodeURIComponent(productName)}&limit=20`, { cookie: authCookie });
const employeeMovementItem = employeeHistory.data?.items.find((item) => item.note === 'Entrada do funcionário QA');
check(
  'responsável é o usuário logado, não o campo digitado',
  employeeMovementItem?.user_name === employeeName,
  JSON.stringify(employeeMovementItem)
);

if (employeeMovementItem) {
  const cleanupMovement = await call(`/api/movements/${employeeMovementItem.id}`, {
    method: 'DELETE',
    body: { reason: 'Cancelamento do funcionário QA' },
    cookie: authCookie,
  });
  check(
    'admin cancela movimentação do funcionário',
    cleanupMovement.status === 200 && cleanupMovement.data?.stock === 10 && cleanupMovement.data?.cancelled === true,
    JSON.stringify(cleanupMovement.data)
  );
}

/* Exportação CSV e auditoria --------------------------------------------- */

const productsCsv = await fetchRaw('/api/export/products.csv', { cookie: authCookie });
check(
  'exporta produtos em CSV com BOM, separador ; e vírgula decimal',
  productsCsv.status === 200
    && (productsCsv.headers.get('content-type') || '').includes('text/csv')
    && /attachment; filename="estoque-produtos-\d{8}-\d{6}\.csv"/.test(productsCsv.headers.get('content-disposition') || '')
    && productsCsv.text.startsWith('\uFEFF')
    && productsCsv.text.includes('ID;Produto;Categoria;Código de barras;Unidade;Estoque atual;Estoque mínimo')
    && productsCsv.text.includes(decimalProductName)
    && productsCsv.text.includes('3,5'),
  productsCsv.text.slice(0, 260)
);

const movementsCsv = await fetchRaw(`/api/export/movements.csv?q=${encodeURIComponent(productName)}&status=voided`, { cookie: authCookie });
check(
  'exporta movimentações filtradas em CSV',
  movementsCsv.status === 200
    && movementsCsv.text.startsWith('\uFEFF')
    && movementsCsv.text.includes('Situação')
    && movementsCsv.text.includes('Cancelada')
    && movementsCsv.text.includes('Cancelamento QA')
    && movementsCsv.text.includes(productName),
  movementsCsv.text.slice(0, 320)
);

const replenishmentCsv = await fetchRaw('/api/export/replenishment.csv', { cookie: authCookie });
check(
  'exporta relatório de reposição em CSV',
  replenishmentCsv.status === 200
    && replenishmentCsv.text.includes('Quantidade a repor')
    && replenishmentCsv.text.includes(decimalProductName)
    && replenishmentCsv.text.includes('1,5'),
  replenishmentCsv.text.slice(0, 300)
);

const countSheetCsv = await fetchRaw('/api/export/count-sheet.csv', { cookie: authCookie });
check(
  'exporta lista de contagem em CSV',
  countSheetCsv.status === 200
    && countSheetCsv.text.includes('Quantidade contada')
    && countSheetCsv.text.includes(decimalProductName),
  countSheetCsv.text.slice(0, 300)
);

const exportNoAuth = await fetchRaw('/api/export/products.csv');
check('exportação exige login', exportNoAuth.status === 401);

const exportEmployee = await fetchRaw('/api/export/count-sheet.csv', { cookie: employeeCookie });
check('funcionário pode exportar CSV', exportEmployee.status === 200 && exportEmployee.text.startsWith('\uFEFF'));

const auditAdmin = await call('/api/audit?limit=200', { cookie: authCookie });
check(
  'auditoria registra ajuste, cancelamento e movimentação',
  auditAdmin.status === 200
    && auditAdmin.data.items.some((item) => item.action === 'stock.adjust')
    && auditAdmin.data.items.some((item) => item.action === 'movement.cancel')
    && auditAdmin.data.items.some((item) => item.action === 'movement.create'),
  JSON.stringify(auditAdmin.data?.total)
);

const auditFiltered = await call('/api/audit?action=movement.cancel&q=QA', { cookie: authCookie });
check(
  'auditoria aceita filtros de ação e texto',
  auditFiltered.status === 200
    && auditFiltered.data.items.length > 0
    && auditFiltered.data.items.every((item) => item.action === 'movement.cancel'),
  JSON.stringify(auditFiltered.data?.total)
);

const auditEmployee = await call('/api/audit', { cookie: employeeCookie });
check('funcionário não acessa auditoria', auditEmployee.status === 403);

const auditNoAuth = await call('/api/audit');
check('auditoria exige login', auditNoAuth.status === 401);

if (createdEmployee.data?.id) {
  const deleteEmployee = await call(`/api/users/${createdEmployee.data.id}`, { method: 'DELETE', cookie: authCookie });
  check('admin exclui usuário de teste', deleteEmployee.status === 200);
}

if (decimalProduct.data?.id) {
  const deleteDecimalProduct = await call(`/api/products/${decimalProduct.data.id}`, { method: 'DELETE', cookie: authCookie });
  check('exclui produto decimal de teste', deleteDecimalProduct.status === 200);
}
if (decimalCategory.data?.id) {
  const deleteDecimalCategory = await call(`/api/categories/${decimalCategory.data.id}`, { method: 'DELETE', cookie: authCookie });
  check('exclui categoria do produto decimal', deleteDecimalCategory.status === 200);
}

const renamed = await call(`/api/products/${createdProduct.data?.id}`, {
  method: 'PATCH',
  body: { name: `${productName} editado`, minStock: 3 },
  cookie: authCookie
});
check('edita produto', renamed.status === 200 && renamed.data?.name === `${productName} editado` && renamed.data?.min_stock === 3);

const secondCategory = await call('/api/categories', {
  method: 'POST',
  body: { name: secondCategoryName, color: '#b4553a' },
  cookie: authCookie
});
check('cria segunda categoria', secondCategory.status === 201);

const moved = await call(`/api/products/${createdProduct.data?.id}`, {
  method: 'PATCH',
  body: { categoryId: secondCategory.data?.id },
  cookie: authCookie
});
check('move produto de categoria', moved.status === 200 && moved.data?.category_id === secondCategory.data?.id);

const deleteCategory = await call(`/api/categories/${secondCategory.data?.id}`, { method: 'DELETE', cookie: authCookie });
check('exclui categoria', deleteCategory.status === 200);

const afterCategoryDelete = await call(`/api/products/${createdProduct.data?.id}`, { cookie: authCookie });
check('produto fica sem categoria após excluir a categoria', afterCategoryDelete.data?.category_id === null);

const deleteProduct = await call(`/api/products/${createdProduct.data?.id}`, { method: 'DELETE', cookie: authCookie });
check('exclui produto e seu histórico', deleteProduct.status === 200);

// Test 404 on deleted product
const notFound = await call(`/api/products/${createdProduct.data?.id}`, { cookie: authCookie });
check('produto excluído retorna 404', notFound.status === 404);

// SSE ready check - just verify it returns 200 and correct content-type
const sseCheck = await fetch(`${BASE}/api/events`, {
  method: 'GET',
  headers: { 'Cookie': authCookie },
});
check('SSE endpoint responde', sseCheck.status === 200);
check('SSE endpoint retorna text/event-stream', sseCheck.headers.get('content-type')?.includes('text/event-stream'));
// Close the connection to avoid hanging
sseCheck.body?.cancel?.();

/* Backups ---------------------------------------------------------------- */

const backupsList = await call('/api/backups', { cookie: authCookie });
check(
  'lista de backups e retenção',
  backupsList.status === 200 && Array.isArray(backupsList.data?.items) && backupsList.data?.retention?.months === 4,
  JSON.stringify(backupsList.data?.retention)
);

const createdBackup = await call('/api/backups', { method: 'POST', cookie: authCookie });
check(
  'cria backup manual em JSON legível',
  createdBackup.status === 201
    && /^manual-\d{8}-\d{6}\.json$/.test(createdBackup.data?.name || '')
    && createdBackup.data?.format === 'json',
  JSON.stringify(createdBackup.data)
);

let activeCookie = authCookie;

if (createdBackup.data?.name) {
  const dl = await fetch(`${BASE}/api/backups/${createdBackup.data.name}/download`, { headers: { 'Cookie': authCookie } });
  const body = await dl.arrayBuffer();
  check('baixa backup', dl.status === 200 && body.byteLength > 0 && (dl.headers.get('content-type') || '').includes('application/json'));
  let snapshot = null;
  try { snapshot = JSON.parse(new TextDecoder().decode(body)); } catch { /* inválido */ }
  check(
    'backup é JSON válido do Estoque (com auditoria)',
    snapshot?.format === 'estoque-backup'
      && Array.isArray(snapshot?.data?.users)
      && Array.isArray(snapshot?.data?.products)
      && Array.isArray(snapshot?.data?.movements)
      && Array.isArray(snapshot?.data?.audit),
  );

  // Snapshot com quantidade fracionada em unidade inteira é rejeitado antes de aplicar
  if (snapshot?.format === 'estoque-backup' && Array.isArray(snapshot.data?.products)) {
    const invalidSnapshot = JSON.parse(JSON.stringify(snapshot));
    const nextProductId = invalidSnapshot.data.products.reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1;
    invalidSnapshot.data.products.push({
      id: nextProductId,
      name: 'Produto inválido QA',
      unit: 'un',
      min_stock: 1.5,
      stock_base: 0,
      notes: '',
    });
    const badUnitRestore = await call('/api/backups/restore', {
      method: 'POST',
      body: invalidSnapshot,
      cookie: authCookie,
    });
    check(
      'restauração rejeita quantidade fracionada em unidade inteira',
      badUnitRestore.status === 400,
      `status ${badUnitRestore.status} ${JSON.stringify(badUnitRestore.data)}`
    );
  }

  // Restauração pela API: cria um marcador depois do backup e volta ao estado do backup
  const markerCategory = await call('/api/categories', {
    method: 'POST',
    body: { name: `Restore QA ${suffix}`, color: '#b4553a' },
    cookie: authCookie,
  });
  check('cria categoria marcadora após o backup', markerCategory.status === 201);

  const restored = await call('/api/backups/restore', {
    method: 'POST',
    body: { name: createdBackup.data.name },
    cookie: authCookie,
  });
  check(
    'restaura backup pela API',
    restored.status === 200 && restored.data?.ok === true
      && /^estoque-antes-restauracao-\d{8}-\d{6}(-\d+)?\.json$/.test(restored.data?.safetyBackup?.name || ''),
    JSON.stringify(restored.data),
  );

  const oldSession = await call('/api/bootstrap', { cookie: authCookie });
  check('restauração encerra as sessões antigas', oldSession.status === 401);

  const relogin = await call('/api/auth/login', {
    method: 'POST',
    body: { username: 'admin', password: 'admin123' },
  });
  check('login funciona após restauração', relogin.status === 200);
  activeCookie = relogin.cookie;

  const categoriesAfterRestore = await call('/api/categories', { cookie: activeCookie });
  check(
    'backup restaurado desfaz alterações posteriores',
    categoriesAfterRestore.status === 200
      && !categoriesAfterRestore.data.items.some((item) => item.name === `Restore QA ${suffix}`),
  );

  const auditAfterRestore = await call('/api/audit?action=backup.restore', { cookie: activeCookie });
  check(
    'restauração registra auditoria backup.restore',
    auditAfterRestore.status === 200
      && auditAfterRestore.data.items.some((item) => item.action === 'backup.restore' && item.username === 'admin'),
    JSON.stringify(auditAfterRestore.data?.items?.[0]),
  );

  const badUpload = await call('/api/backups/restore', {
    method: 'POST',
    body: { upload: { fileName: 'invalido.json', base64: Buffer.from('isto não é um backup').toString('base64') } },
    cookie: activeCookie,
  });
  check('rejeita arquivo de backup inválido', badUpload.status === 400);

  const delBackup = await call(`/api/backups/${createdBackup.data.name}`, { method: 'DELETE', cookie: activeCookie });
  check('exclui backup', delBackup.status === 200);
}

const backupNoAuth = await call('/api/backups');
check('backup exige login', backupNoAuth.status === 401);

const backupTraversal = await call('/api/backups/..%2F..%2Festoque.db', { method: 'DELETE', cookie: activeCookie });
check('bloqueia path traversal em backup', backupTraversal.status >= 400);

/* Regressões de validação e permissões ------------------------------- */

// Login com payloads malformados
const badLoginArray = await call('/api/auth/login', { method: 'POST', body: { username: ['admin'], password: 'admin123' } });
check('login rejeita username array', badLoginArray.status === 400, `status ${badLoginArray.status}`);
const badLoginNoPass = await call('/api/auth/login', { method: 'POST', body: { username: 'admin' } });
check('login rejeita sem senha', badLoginNoPass.status === 400, `status ${badLoginNoPass.status}`);
const badLoginArrayBody = await call('/api/auth/login', { method: 'POST', body: [] });
check('login rejeita corpo array', badLoginArrayBody.status === 400, `status ${badLoginArrayBody.status}`);

// userId inválido na troca de senha
const badPwUserId = await call('/api/auth/password', { method: 'POST', body: { userId: true, newPassword: 'NovaSenha123' }, cookie: activeCookie });
check('troca de senha rejeita userId booleano', badPwUserId.status === 400, `status ${badPwUserId.status}`);

// Papel inválido ao editar usuário (não deve virar 500)
const invalidRoleEdit = await call('/api/users/1', { method: 'PATCH', body: { role: 'root' }, cookie: activeCookie });
check('edição de usuário com papel inválido retorna 400', invalidRoleEdit.status === 400, `status ${invalidRoleEdit.status} ${JSON.stringify(invalidRoleEdit.data)}`);
// Único admin não pode se rebaixar
const demoteSelf = await call('/api/users/1', { method: 'PATCH', body: { role: 'funcionario' }, cookie: activeCookie });
check('único admin não pode se rebaixar', demoteSelf.status === 400, `status ${demoteSelf.status}`);

// Paginação com valores não inteiros é normalizada
const badPagination = await call('/api/movements?limit=1.5&offset=2.7', { cookie: activeCookie });
check('paginação fracionária normaliza para inteiros', badPagination.status === 200 && Number.isInteger(badPagination.data?.limit) && Number.isInteger(badPagination.data?.offset), `status ${badPagination.status}`);

// Método não suportado em rota conhecida retorna 405
const methodNotAllowed = await call('/api/products', { method: 'DELETE', cookie: activeCookie });
check('método não suportado em rota conhecida retorna 405', methodNotAllowed.status === 405, `status ${methodNotAllowed.status}`);
const loginWrongMethod = await call('/api/auth/login');
check('login por método errado retorna 405', loginWrongMethod.status === 405, `status ${loginWrongMethod.status}`);

// Produto mínimo para testes de quantidade/data inválidos
const regProd = await call('/api/products', { method: 'POST', body: { name: `Produto QA ${suffix}`, unit: 'un' }, cookie: activeCookie });
check('cria produto para validação', regProd.status === 201, JSON.stringify(regProd.data));
const regPid = regProd.data?.id;

const blankQty = await call('/api/movements', { method: 'POST', body: { productId: regPid, kind: 'in', quantity: '   ' }, cookie: activeCookie });
check('movimentação rejeita quantidade em branco', blankQty.status === 400, `status ${blankQty.status}`);
const boolQty = await call('/api/movements', { method: 'POST', body: { productId: regPid, kind: 'in', quantity: true }, cookie: activeCookie });
check('movimentação rejeita quantidade booleano', boolQty.status === 400, `status ${boolQty.status}`);
const badOccurredAt = await call('/api/inventory/adjust', { method: 'POST', body: { productId: regPid, countedQuantity: 5, reason: 'x', occurredAt: 'não-é-data' }, cookie: activeCookie });
check('ajuste rejeita data inválida', badOccurredAt.status === 400, `status ${badOccurredAt.status}`);

// Supervisor: lista backups, não restaura, edita o próprio perfil mantendo o papel
const supName = `Supervisor QA ${suffix}`;
const supCreate = await call('/api/users', { method: 'POST', body: { username: `qa.sup.${suffix}`, name: supName, password: 'SenhaQA123', role: 'supervisor' }, cookie: activeCookie });
check('admin cria supervisor', supCreate.status === 201, JSON.stringify(supCreate.data));
const supLogin = await call('/api/auth/login', { method: 'POST', body: { username: `qa.sup.${suffix}`, password: 'SenhaQA123' } });
check('login supervisor', supLogin.status === 200 && supLogin.data?.user?.role === 'supervisor');
const supCookie = supLogin.cookie;
const supBackupList = await call('/api/backups', { cookie: supCookie });
check('supervisor lista backups', supBackupList.status === 200, `status ${supBackupList.status}`);
const supRestore = await call('/api/backups/restore', { method: 'POST', body: { name: 'x' }, cookie: supCookie });
check('supervisor não restaura backup (403)', supRestore.status === 403, `status ${supRestore.status}`);
const supPatchSelf = await call(`/api/users/${supCreate.data?.id}`, { method: 'PATCH', body: { name: supName, role: 'supervisor' }, cookie: supCookie });
check('supervisor mantém o próprio papel ao editar', supPatchSelf.status === 200 && supPatchSelf.data?.role === 'supervisor', `status ${supPatchSelf.status} ${JSON.stringify(supPatchSelf.data)}`);

// Caminhos estáticos perigosos
const staticBad = await fetchRaw('/..%2F..%2Festoque.db');
check('estático bloqueia path traversal', staticBad.status === 404, `status ${staticBad.status}`);
const staticNull = await fetchRaw('/%00');
check('estático bloqueia null byte', staticNull.status === 404, `status ${staticNull.status}`);

// Corpo acima do limite retorna 413 JSON
const bigRes = await fetch(`${BASE}/api/auth/login`, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'a'.repeat(1100000), password: 'x' }),
});
const bigBody = await bigRes.text();
const bigParsed = JSON.parse(bigBody);
check('corpo acima do limite retorna 413 JSON', bigRes.status === 413 && typeof bigParsed.error === 'string', `${bigRes.status} ${bigBody.slice(0, 80)}`);

console.log(`\n  ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);