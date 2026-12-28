import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation } from '@tanstack/react-query';
import { useRef } from 'react';
import { useForm } from 'react-hook-form';
import { Link, useNavigate } from 'react-router-dom';
import { z } from 'zod';
import { ErrorNotice, Spinner } from '../components/Feedback';
import { ApiError, api, errorMessage } from '../lib/api';
import { useCart } from '../lib/cart';
import { formatMoney, isValidCpf, maskCpf, maskPhone, onlyDigits } from '../lib/format';
import { rememberOrder } from '../lib/order-history';

/** Mesmas regras do backend, para avisar antes de enviar. O backend valida de novo. */
const checkoutSchema = z.object({
  name: z
    .string()
    .trim()
    .min(3, 'Informe seu nome completo')
    .max(120, 'Nome muito longo')
    .refine((name) => name.split(/\s+/).length >= 2, 'Informe nome e sobrenome'),
  email: z.email('Informe um e-mail válido, como nome@exemplo.com'),
  phone: z.string().refine((phone) => [10, 11].includes(onlyDigits(phone).length), 'Informe o telefone com DDD'),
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

export function CheckoutPage() {
  const navigate = useNavigate();
  const { lines, totalCents, clear } = useCart();
  // Uma chave por visita ao checkout: duplo clique ou reenvio não cria dois pedidos.
  const idempotencyKey = useRef(crypto.randomUUID());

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
    mutationFn: (form: CheckoutForm) =>
      api.createOrder(
        {
          customer: form,
          items: lines.map((line) => ({ productId: line.product.id, quantity: line.quantity })),
        },
        idempotencyKey.current,
      ),
    onSuccess: (order) => {
      rememberOrder({ id: order.id, code: order.code, createdAt: order.createdAt });
      clear();
      // A tela do pedido inicia o pagamento e acompanha o estado.
      navigate(`/pedidos/${order.id}`, { replace: true });
    },
    onError: (error) => {
      if (!(error instanceof ApiError)) return;
      for (const { field, message } of error.fieldErrors) {
        const name = API_FIELDS[field];
        if (name) setError(name, { message });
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
        <Link to="/" className="btn btn-primario mt-6">
          Ver produtos
        </Link>
      </div>
    );
  }

  const submitting = createOrder.isPending;
  const serverError =
    createOrder.isError && !(createOrder.error instanceof ApiError && createOrder.error.code === 'VALIDATION_ERROR');

  return (
    <div className="pt-8">
      <Link to="/" className="btn-texto -ml-2">
        Voltar para os produtos
      </Link>
      <h1 className="mt-2 text-4xl font-extrabold">Finalizar compra</h1>

      <div className="mt-6 grid gap-8 lg:grid-cols-[1fr_22rem]">
        <form onSubmit={handleSubmit((form) => createOrder.mutate(form))} noValidate className="space-y-5">
          <fieldset disabled={submitting} className="space-y-5 rounded-2xl border border-linha bg-white p-5 sm:p-6">
            <legend className="sr-only">Seus dados</legend>
            <h2 className="text-2xl font-bold">Seus dados</h2>
            <p className="-mt-3 text-sm text-sombra">Usamos esses dados para gerar a cobrança PIX no seu nome.</p>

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

          <button type="submit" className="btn btn-destaque w-full sm:w-auto" disabled={submitting}>
            {submitting ? (
              <>
                <Spinner /> Criando pedido…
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
