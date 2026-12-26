import { createContext } from 'react'

// Shared CLI status belongs to App; cards must not probe four executables per menu.
export const PiSetupContext = createContext<(() => void) | null>(null)
