(() => {
  function fileAsDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('Không đọc được ảnh đã chọn.'));
      reader.readAsDataURL(file);
    });
  }

  function showMessage(root, text, error = false) {
    const message = root.querySelector('[data-pod-message]');
    message.textContent = text;
    message.dataset.error = String(error);
    message.hidden = false;
  }

  function buildField(slot, prefix) {
    const wrap = document.createElement('div');
    wrap.className = 'pod-customizer__field';
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.id = `${prefix}-${slot.id}`;
    input.dataset.slotId = slot.id;
    input.dataset.slotType = slot.type;
    input.required = slot.required;
    label.htmlFor = input.id;
    label.textContent = `${slot.label}${slot.required ? ' *' : ''}`;
    if (slot.type === 'text') {
      input.type = 'text';
      input.maxLength = slot.maxLength;
    } else {
      input.type = 'file';
      input.accept = 'image/png,image/jpeg,image/webp';
    }
    wrap.append(label, input);
    return wrap;
  }

  const addButtonSelector = 'button[type="submit"][name="add"], button[type="submit"][id*="ProductSubmitButton"], input[type="submit"][name="add"]';

  function isProductForm(form) {
    if (!form || /product-form-installment/i.test(form.id || '')) return false;
    return Boolean(form.querySelector(addButtonSelector));
  }

  function isInstallmentForm(form) {
    return /product-form-installment/i.test(form?.id || '');
  }

  function findProductForm(root) {
    const localScope = root.closest('section') || root.closest('main');
    const scopes = localScope ? [localScope, document] : [document];
    for (const scope of scopes) {
      const preferred = scope.querySelector('product-form form[action*="/cart/add"]');
      if (preferred && !isInstallmentForm(preferred)) return preferred;
      const addButton = scope.querySelector(addButtonSelector);
      if (isProductForm(addButton?.form)) return addButton.form;
      const fallback = [...(scope.querySelectorAll?.('form[action*="/cart/add"]') || [])].find(isProductForm);
      if (fallback) return fallback;
    }
    return null;
  }

  function hideAcceleratedCheckout(productForm) {
    if (!productForm) return;
    const selector = '.shopify-payment-button, shopify-accelerated-checkout, shopify-buy-it-now-button, [data-shopify="payment-button"]';
    const hide = () => {
      (productForm.querySelectorAll?.(selector) || []).forEach(element => {
        element.hidden = true;
        element.setAttribute('aria-hidden', 'true');
        element.style.display = 'none';
        element.querySelectorAll?.('button').forEach(button => { button.disabled = true; });
      });
    };
    hide();
    if (typeof MutationObserver !== 'undefined') new MutationObserver(hide).observe(productForm, {childList: true, subtree: true});
  }

  async function initialize(root) {
    if (root.dataset.initialized) return;
    root.dataset.initialized = 'true';
    const endpoint = root.dataset.apiEndpoint.replace(/\/$/, '');
    const token = root.dataset.publicToken;
    const save = root.querySelector('[data-pod-save]');
    const productForm = findProductForm(root);
    let hidden = productForm?.querySelector('input[name="properties[_pod_customization_token]"]');
    let revision = 0;
    let attemptId = '';
    const selectedVariantId = () => String(productForm?.querySelector('[name="id"]')?.value || '');
    let currentVariantId = selectedVariantId();
    let savedVariantId = '';
    if (productForm && !hidden) {
      hidden = document.createElement('input');
      hidden.type = 'hidden';
      hidden.name = 'properties[_pod_customization_token]';
      productForm.append(hidden);
    }
    hideAcceleratedCheckout(productForm);
    save.disabled = true;
    const invalidate = () => {
      revision += 1;
      attemptId = '';
      if (hidden) hidden.value = '';
      root.querySelector('[data-pod-preview]').hidden = true;
      savedVariantId = '';
    };
    root.addEventListener('input', invalidate);
    const checkVariant = () => {
      const variantId = selectedVariantId();
      if (variantId !== currentVariantId) { currentVariantId = variantId; invalidate(); }
      return variantId;
    };
    productForm?.addEventListener('change', checkVariant);
    productForm?.addEventListener('input', checkVariant);
    productForm?.addEventListener('submit', event => {
      checkVariant();
      if (!hidden?.value || savedVariantId !== selectedVariantId()) {
        event.preventDefault();
        event.stopImmediatePropagation();
        showMessage(root, 'Vui lòng lưu tùy chỉnh trước khi thêm sản phẩm vào giỏ.', true);
        root.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }, true);
    if (!endpoint || !token || (!endpoint.startsWith('https://') && !/^http:\/\/(127\.0\.0\.1|localhost)(?::|\/|$)/.test(endpoint))) {
      showMessage(root, 'Chủ shop chưa cấu hình HTTPS endpoint và public template token.', true);
      return;
    }
    let template;
    try {
      const response = await fetch(`${endpoint}/api/customize/template/${encodeURIComponent(token)}`);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Không tải được mẫu tùy chỉnh.');
      template = data;
      root.querySelector('[data-pod-fields]').replaceChildren(...data.slots.map(slot => buildField(slot, root.id || 'pod')));
      save.disabled = false;
    } catch (error) {
      save.disabled = true;
      showMessage(root, error.message, true);
      return;
    }

    save.addEventListener('click', async () => {
      const submittedVariantId = checkVariant();
      if (hidden) hidden.value = '';
      const inputs = [...root.querySelectorAll('[data-slot-id]')];
      if (inputs.some(input => !input.reportValidity())) return;
      const submittedRevision = revision;
      attemptId ||= crypto.randomUUID();
      const submittedAttemptId = attemptId;
      save.disabled = true;
      save.textContent = 'Đang tạo bản xem trước…';
      try {
        const values = [];
        for (const input of inputs) {
          if (input.dataset.slotType === 'text' && input.value.trim()) values.push({ slotId: input.dataset.slotId, value: input.value });
          if (input.dataset.slotType === 'image' && input.files[0]) {
            if (input.files[0].size > 12 * 1024 * 1024) throw new Error('Ảnh tải lên phải nhỏ hơn 12 MB.');
            values.push({ slotId: input.dataset.slotId, dataUrl: await fileAsDataUrl(input.files[0]) });
          }
        }
        const response = await fetch(`${endpoint}/api/customize/snapshots`, {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, values, attemptId: submittedAttemptId, ...(submittedVariantId ? { variantId: submittedVariantId } : {}) }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || 'Không lưu được bản tùy chỉnh.');
        checkVariant();
        if (submittedRevision !== revision) throw new Error('Nội dung đã thay đổi trong lúc lưu. Vui lòng lưu lại tùy chỉnh mới.');
        if (!hidden) throw new Error('Không tìm thấy product form Shopify để gắn bản tùy chỉnh.');
        hidden.value = result.customizationToken;
        savedVariantId = submittedVariantId;
        const previewWrap = root.querySelector('[data-pod-preview]');
        root.querySelector('[data-pod-preview-image]').src = result.previewUrl;
        previewWrap.hidden = false;
        attemptId = '';
        showMessage(root, 'Đã lưu tùy chỉnh. Bạn có thể dùng nút thêm vào giỏ hàng của cửa hàng.');
      } catch (error) {
        showMessage(root, error.message, true);
      } finally {
        save.disabled = false;
        save.textContent = 'Lưu lại tùy chỉnh';
      }
    });
  }

  function boot(scope = document) {
    scope.querySelectorAll('[data-pod-customizer]').forEach(initialize);
  }
  document.addEventListener('DOMContentLoaded', () => boot());
  document.addEventListener('shopify:section:load', event => boot(event.target));
})();
