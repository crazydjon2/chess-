import { createContext } from 'react'

// Which board "appearance" this is (e.g. room + round). The board builds
// itself tile by tile once per key — screens that remount it for the same
// round (recruit → battle → result) show it whole. No key: once per mount.
export const BoardIntroKey = createContext(null)
