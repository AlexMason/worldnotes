import { createMemoryOAuthRepository } from '../db/oauth-memory'
import { describeOAuthContract } from './helpers/oauth-contract'

let repo = createMemoryOAuthRepository()
describeOAuthContract(
  'memory',
  () => repo,
  async () => {
    repo = createMemoryOAuthRepository()
  },
)
