import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { ErrorNotice, Spinner } from '../components/Feedback';
import { ApiError, api, errorMessage, type CreateOrderInput, type Product } from '../lib/api';
import { reconcileCart, useCart, type CartChange } from '../lib/cart';
import { formatMoney, hasNameAndSurname, isValidCpf, isValidPhone, maskCpf, maskPhone } from '../lib/format';
import { rememberOrder } from '../lib/order-history';
import { usePageTitle } from '../lib/page-title';

/** Mesmas regras do backend, para avisar antes de enviar. O backend valida de novo. */
const checkoutSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, 'Informe seu nome completo')
    .max(120, 'Nome muito longo')
    .refine((name) => !/\d/.test(name), 'O nome não pode ter números')
    .refine(hasNameAndSurname, 'Informe nome e sobrenome'),
  email: z.email('Informe um e-mail válido, como nome@exemplo.com'),
  phone: z.string().refine(isValidPhone, 'Telefone inválido. Informe DDD e número'),
  document: z.string().refine(isValidCpf, 'CPF inválido. Confira os números'),
});

type CheckoutForm = z.infer<typeof checkoutSchema>;
type FieldName = keyof CheckoutForm;

/** Campo da API -> campo do formulário, para mostrar erros do servidor no lugar certo. */
const API_FIELDS: Record<string, FieldName> = {
  'customer.name': 'name',
  'customer.email': 'email',
  'customer.phone': 'phone',
  'customer.document': 'document',
};

/**
 * `crypto.randomUUID()` só existe em HTTPS ou localhost; `getRandomValues` funciona
 * também em http://<ip>, como ao abrir a loja pelo celular na rede local.
 */
const newIdempotencyKey = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Dados atuais de cada produto; null quando ele saiu do catálogo. */
async function fetchCurrentProducts(ids: string[]): Promise<Map<string, Product | null>> {
  const entries = await Promise.all(
    ids.map(async (id): Promise<[string, Product | null]> => {
      try {
        return [id, await api.getProduct(id)];
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) return [id, null];
        throw error;
      }
    }),
  );
  return new Map(entries);
}

export function CheckoutPage() {
  usePageTitle('Finalizar compra');
  const navigate = useNavigate();
  const { lines, totalCents, clear, replace } = useCart();

  // Reenviar os mesmos dados repete a chave e não cria outro pedido. Se a pessoa
  // corrigir algo depois de uma falha, a chave muda, porque já é outro pedido.
  const attempt = useRef({ content: '', key: '' });
  const idempotencyKeyFor = (input: CreateOrderInput) => {
    const content = JSON.stringify(input);
    if (attempt.current.content !== content) attempt.current = { content, key: newIdempotencyKey() };
    return attempt.current.key;
  };

  // O carrinho fica salvo no navegador: confere preços e disponibilidade antes de cobrar.
  const [changes, setChanges] = useState<CartChange[]>([]);
  const [productIds] = useState(() => lines.map((line) => line.product.id));
  const cartCheck = useQuery({
    queryKey: ['cart-check', productIds],
    queryFn: () => fetchCurrentProducts(productIds),
    enabled: productIds.length > 0,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const linesRef = useRef(lines);
  linesRef.current = lines;
  useEffect(() => {
    if (!cartCheck.data) return;
    const result = reconcileCart(linesRef.current, cartCheck.data);
    if (result.changes.length === 0) return;
    setChanges(result.changes);
    replace(result.lines);
  }, [cartCheck.data, replace]);

  const {
    register,
    handleSubmit,
    setValue,
    setError,
    formState: { errors },
  } = useForm<CheckoutForm>({
    resolver: zodResolver(checkoutSchema),
    mode: 'onBlur',
    defaultValues: { name: '', email: '', phone: '', document: '' },
  });

  const createOrder = useMutation({
    mutationFn: (form: CheckoutForm) => {
      const input: CreateOrderInput = {
        customer: form,
        items: lines.map((line) => ({ productId: line.product.id, quantity: line.quantity })),
      };
      return api.createOrder(input, idempotencyKeyFor(input));
    },
    onSuccess: (order) => {
      rememberOrder({ id: order.id, code: order.code, createdAt: order.createdAt });
      clear();
      // A tela do pedido inicia o pagamento e acompanha o estado.
      navigate(`/pedidos/${order.id}`, { replace: true });
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      // Um produto saiu do catálogo entre a conferência e o envio: confere de novo.
      if (error.code === 'PRODUCT_UNAVAILABLE') void cartCheck.refetch();
      let focused = false;
      for (const { field, message } of error.fieldErrors) {
        const name = API_FIELDS[field];
        if (!name) continue;
        setError(name, { message }, { shouldFocus: !focused });
        focused = true;
      }
    },
  });

  if (lines.length === 0 && !createOrder.isSuccess) {
    return (
      <div className="mx-auto max-w-md pt-16 text-center">
        <span aria-hidden className="text-5xl">
          🧺
        </span>
        <h1 className="mt-3 text-3xl font-bold">Seu carrinho está vazio</h1>
        <p className="mt-2 text-sombra">Adicione produtos antes de finalizar a compra.</p>
        <CartChanges changes={changes} />
        <Link to="/" className="btn btn-primario mt-6">
          Ver produtos
        </Link>
      </div>
    );
  }

  const submitting = createOrder.isPending;
  const checkingCart = cartCheck.isFetching;
  const serverError =
    createOrder.isError &&
    !(
      createOrder.error instanceof ApiError &&
      createOrder.error.code === 'VALIDATION_ERROR' &&
      createOrder.error.fieldErrors.some(({ field }) => field in API_FIELDS)
    );

  return (
    <div className="pt-8">
      <Link to="/" className="btn-texto -ml-2">
        Voltar para os produtos
      </Link>
      <h1 className="mt-2 text-4xl font-extrabold">Finalizar compra</h1>
      <CartChanges changes={changes} />

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_22rem]">
        <form onSubmit={handleSubmit((form) => createOrder.mutate(form))} noValidate className="space-y-5">
          <fieldset disabled={submitting} className="space-y-5 rounded-2xl border border-linha bg-white p-5 sm:p-6">
            <legend className="sr-only">Seus dados</legend>
            <h2 className="text-2xl font-bold">Seus dados</h2>
            <p className="-mt-3 text-sm text-sombra">Usamos esses dados para identificar o seu pedido.</p>

            <Field label="Nome completo" id="name" error={errors.name?.message}>
              <input id="name" autoComplete="name" className="campo" {...fieldProps('name', errors)} {...register('name')} />
            </Field>

            <Field label="E-mail" id="email" error={errors.email?.message}>
              <input
                id="email"
                type="email"
                inputMode="email"
                autoComplete="email"
                className="campo"
                {...fieldProps('email', errors)}
                {...register('email')}
              />
            </Field>

            <div className="grid gap-5 sm:grid-cols-2">
              <Field label="Celular com DDD" id="phone" error={errors.phone?.message}>
                <input
                  id="phone"
                  type="tel"
                  inputMode="numeric"
                  autoComplete="tel-national"
                  placeholder="(89) 99999-0000"
                  className="campo"
                  {...fieldProps('phone', errors)}
                  {...register('phone', {
                    onChange: (event) => setValue('phone', maskPhone(event.target.value)),
                  })}
                />
              </Field>

              <Field label="CPF" id="document" error={errors.document?.message}>
                <input
                  id="document"
                  inputMode="numeric"
                  autoComplete="off"
                  placeholder="000.000.000-00"
                  className="campo"
                  {...fieldProps('document', errors)}
                  {...register('document', {
                    onChange: (event) => setValue('document', maskCpf(event.target.value)),
                  })}
                />
              </Field>
            </div>
          </fieldset>

          {serverError && (
            <ErrorNotice title="Não foi possível criar seu pedido">{errorMessage(createOrder.error)}</ErrorNotice>
          )}

          <button type="submit" className="btn btn-destaque w-full sm:w-auto" disabled={submitting || checkingCart}>
            {submitting ? (
              <>
                <Spinner /> Criando pedido…
              </>
            ) : checkingCart ? (
              <>
                <Spinner /> Conferindo preços…
              </>
            ) : (
              `Pagar ${formatMoney(totalCents)} com PIX`
            )}
          </button>
          <p className="text-sm text-sombra">
            Ao continuar, geramos um código PIX. O pedido só é confirmado depois que o pagamento for aprovado.
          </p>
        </form>

        <aside aria-labelledby="titulo-resumo" className="h-fit rounded-2xl border border-linha bg-white p-5 lg:sticky lg:top-24">
          <h2 id="titulo-resumo" className="text-2xl font-bold">
            Resumo
          </h2>
          <ul className="mt-3 divide-y divide-linha">
            {lines.map(({ product, quantity }) => (
              <li key={product.id} className="flex justify-between gap-3 py-2.5">
                <span>
                  <span className="font-semibold">{quantity}×</span> {product.name}
                </span>
                <span className="shrink-0 font-semibold">{formatMoney(product.priceCents * quantity)}</span>
              </li>
            ))}
          </ul>
          <div className="mt-3 flex items-baseline justify-between border-t-2 border-tinta pt-3">
            <span className="font-semibold">Total</span>
            <span className="font-display text-2xl font-extrabold">{formatMoney(totalCents)}</span>
          </div>
        </aside>
      </div>
    </div>
  );
}

/** Avisa o que mudou no carrinho desde que os produtos foram adicionados. */
function CartChanges({ changes }: { changes: CartChange[] }) {
  if (changes.length === 0) return null;
  return (
    <div role="status" className="mt-4 rounded-xl border-2 border-cajuina bg-cajuina-claro p-4 text-left">
      <p className="font-semibold">Atualizamos seu carrinho</p>
      <ul className="mt-1 list-disc pl-5 text-sm">
        {changes.map((change) => (
          <li key={change.name}>
            {change.newPriceCents === null
              ? `${change.name} não está mais disponível e foi removido.`
              : `${change.name}: o preço mudou de ${formatMoney(change.oldPriceCents)} para ${formatMoney(change.newPriceCents)}.`}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Atributos de acessibilidade que ligam o campo à sua mensagem de erro. */
function fieldProps(name: FieldName, errors: Partial<Record<FieldName, unknown>>) {
  const invalid = Boolean(errors[name]);
  return { 'aria-invalid': invalid, 'aria-describedby': invalid ? `${name}-erro` : undefined };
}

function Field({ label, id, error, children }: { label: string; id: string; error?: string; children: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-semibold">
        {label}
      </label>
      {children}
      {error && (
        <p id={`${id}-erro`} role="alert" className="mt-1 text-sm font-semibold text-caju">
          {error}
        </p>
      )}
    </div>
  );
}
