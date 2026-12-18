'use client';

import { useFormStatus } from 'react-dom';

export function CreateCutSubmit() {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className="rounded bg-black text-white py-2 w-fit px-4 disabled:opacity-60 disabled:pointer-events-none min-w-[120px]"
      aria-busy={pending}
    >
      {pending ? 'Создаём…' : 'Создать'}
    </button>
  );
}
