import { onlyDigits } from './cpf.js';

/** DDDs em uso no Brasil, segundo o plano de numeração da Anatel. */
const AREA_CODE = '(1[1-9]|2[12478]|3[1-578]|4[1-9]|5[1345]|6[1-9]|7[134579]|8[1-9]|9[1-9])';
/** Celular tem 9 dígitos e começa com 9; fixo tem 8 e começa de 2 a 5. */
const PHONE = new RegExp(`^${AREA_CODE}(9\\d{8}|[2-5]\\d{7})$`);

export const isValidPhone = (value: string): boolean => PHONE.test(onlyDigits(value));

/** Ao menos duas palavras com letras. */
export const hasNameAndSurname = (name: string): boolean =>
  name.split(/\s+/).filter((word) => /\p{L}/u.test(word)).length >= 2;
