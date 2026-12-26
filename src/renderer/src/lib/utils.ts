import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

// `text-2xs` is ours: without this it would count as a colour and drop out beside one.
const twMerge = extendTailwindMerge({ extend: { theme: { text: ['2xs'] } } })

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}
