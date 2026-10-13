const token = document.body.dataset.publicToken;
const form = document.querySelector('#customize-form');
const fields = document.querySelector('#slot-fields');
const errorBox = document.querySelector('#form-error');
const successBox = document.querySelector('#success-message');
const preview = document.querySelector('#preview-image');
const emptyPreview = document.querySelector('.empty-preview');
let template;
let revision = 0;
let attemptId = '';
let variantInput;
let currentVariantId = '';
const selectedVariantId = () => variantInput?.value || '';

function fieldFor(slot) {
  const container = document.createElement('div');
  container.className = 'field';
  const head = document.createElement('div');
  head.className = 'field-head';
  const label = document.createElement('label');
  const input = document.createElement('input');
  input.id = `slot-${slot.id}`;
  input.name = slot.id;
  input.required = slot.required;
  label.htmlFor = input.id;
  label.textContent = `${slot.label}${slot.required ? ' *' : ''}`;
  head.append(label);

  if (slot.type === 'text') {
    input.type = 'text';
    input.maxLength = slot.maxLength;
    input.placeholder = `Nhập ${slot.label.toLocaleLowerCase('vi')}`;
    const counter = document.createElement('span');
    counter.className = 'counter';
    counter.textContent = `0/${slot.maxLength}`;
    input.addEventListener('input', () => { counter.textContent = `${input.value.length}/${slot.maxLength}`; });
    head.append(counter);
    container.append(head, input);
  } else {
    input.type = 'file';
    input.accept = 'image/png,image/jpeg,image/webp';
    const wrapper = document.createElement('label');
    wrapper.className = 'file-control';
    wrapper.htmlFor = input.id;
    const badge = document.createElement('span');
    badge.className = 'file-badge';
    badge.textContent = 'Ảnh';
    const fileName = document.createElement('span');
    fileName.className = 'file-name';
    fileName.textContent = 'Chọn ảnh PNG, JPEG hoặc WebP, tối đa 12 MB';
    input.addEventListener('change', () => { fileName.textContent = input.files?.[0]?.name || 'Chưa chọn ảnh'; });
    wrapper.append(input, badge, fileName);
    container.append(head, wrapper);
  }
  return container;
}

function fileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Không đọc được ảnh đã chọn.'));
    reader.readAsDataURL(file);
  });
}

function invalidatePreview() {
  revision += 1;
  attemptId = '';
  preview.hidden = true;
  emptyPreview.hidden = false;
  successBox.hidden = true;
}

function checkVariant() {
  const variantId = selectedVariantId();
  if (variantId !== currentVariantId) {
    currentVariantId = variantId;
    invalidatePreview();
  }
  return variantId;
}

form.addEventListener('input', () => {
  invalidatePreview();
  currentVariantId = selectedVariantId();
});
form.addEventListener('change', checkVariant);

function variantField(data) {
  if (!data.variants) return null;
  if (!data.variants.length) throw new Error('Mẫu Shopify chưa có biến thể để xem trước.');
  const container = document.createElement('div');
  container.className = 'field';
  const label = document.createElement('label');
  label.htmlFor = 'shopify-variant';
  label.textContent = 'Màu và kích cỡ sản phẩm *';
  variantInput = document.createElement('select');
  variantInput.id = 'shopify-variant';
  variantInput.required = true;
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = 'Chọn biến thể sản phẩm';
  variantInput.append(placeholder);
  for (const variant of data.variants) {
    const option = document.createElement('option');
    option.value = variant.id;
    option.textContent = [variant.colorName, variant.sizeName].filter(Boolean).join(' · ') || 'Biến thể sản phẩm';
    variantInput.append(option);
  }
  variantInput.value = data.variants.some(variant => variant.id === data.selectedVariantId) ? data.selectedVariantId : data.variants.length === 1 ? data.variants[0].id : '';
  currentVariantId = selectedVariantId();
  variantInput.addEventListener('change', checkVariant);
  container.append(label, variantInput);
  return container;
}

async function loadTemplate() {
  const response = await fetch(`/api/customize/template/${encodeURIComponent(token)}`);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Không tải được template.');
  template = data;
  document.title = `${data.title} | POD Studio`;
  document.querySelector('#product-title').textContent = `Tạo “${data.title}” của riêng bạn`;
  const selection = variantField(data);
  fields.replaceChildren(...(selection ? [selection] : []), ...data.slots.map(fieldFor));
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  errorBox.hidden = true;
  successBox.hidden = true;
  const submittedVariantId = checkVariant();
  if (!form.reportValidity()) return;
  if (template?.variants && !template.variants.some(variant => variant.id === submittedVariantId)) {
    errorBox.textContent = 'Vui lòng chọn biến thể sản phẩm hợp lệ.';
    errorBox.hidden = false;
    return;
  }
  const submittedRevision = revision;
  attemptId ||= crypto.randomUUID();
  const submittedAttemptId = attemptId;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  button.textContent = 'Đang tạo bản xem trước…';
  try {
    const values = [];
    for (const slot of template.slots) {
      const input = document.querySelector(`#slot-${CSS.escape(slot.id)}`);
      if (slot.type === 'text') {
        if (input.value.trim()) values.push({ slotId: slot.id, value: input.value });
      } else if (input.files[0]) {
        if (input.files[0].size > 12 * 1024 * 1024) throw new Error(`${slot.label} phải nhỏ hơn 12 MB.`);
        values.push({ slotId: slot.id, dataUrl: await fileAsDataUrl(input.files[0]) });
      }
    }
    const response = await fetch('/api/customize/snapshots', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, values, attemptId: submittedAttemptId, ...(submittedVariantId ? {variantId: submittedVariantId} : {}) }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Không tạo được bản xem trước.');
    checkVariant();
    if (submittedRevision !== revision) throw new Error('Nội dung đã thay đổi trong lúc lưu. Vui lòng tạo lại bản xem trước mới.');
    preview.src = result.previewUrl;
    preview.hidden = false;
    emptyPreview.hidden = true;
    successBox.textContent = 'Đã lưu bản tùy chỉnh. Đây là bản xem trước, không tạo đơn Shopify.';
    successBox.hidden = false;
    attemptId = '';
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    button.disabled = false;
    button.textContent = 'Tạo lại bản xem trước';
  }
});

loadTemplate().catch(error => {
  errorBox.textContent = error.message;
  errorBox.hidden = false;
  form.querySelector('button').disabled = true;
});
