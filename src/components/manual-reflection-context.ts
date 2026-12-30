import { createContext } from 'react'
import type { ReflectionSettings } from './chat-auto-urge'

export const ManualReflectionContext = createContext<ReflectionSettings | null>(null)
