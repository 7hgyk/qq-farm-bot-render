import { defineStore } from 'pinia'
import { ref } from 'vue'
import api, { getApiErrorMessage } from '@/api'

export interface CommerceItemDto {
  id: number
  count: number
  name: string
  image: string
  rarity: number
  description?: string
}

export interface PurchaseLimitDto {
  type: number
  bought: number
  max: number
  remaining: number | null
}

export interface MallGoodsDto {
  id: number
  name: string
  type: number
  rewards: CommerceItemDto[]
  price: CommerceItemDto & { balance: number | null }
  originalPrice?: number | null
  isFree: boolean
  limit: PurchaseLimitDto | null
  isLimited: boolean
  discountText: string
  isDiscounted: boolean
  discountEndTime: number
  available: boolean
  purchasable: boolean
  purchaseStatus?: 'available' | 'sold_out' | 'owned' | 'ad_required' | 'share_required' | 'unavailable'
  unavailableReason?: string
  description?: string
}

export interface MallCatalogDto {
  shopId?: number
  slotType: number
  subSlotType: number
  serverTime: number
  refreshCountdown: number
  currencies: Array<CommerceItemDto & { balanceKnown: boolean }>
  goods: MallGoodsDto[]
}

export interface GameShopTab {
  id: number
  key: string
  label: string
  kind: 'shop' | 'rare'
}

export interface GameShopGoodsDto extends MallGoodsDto {
  remaining?: number
  maxItemCount?: number
  displayCount?: number
  displayPrice?: number
  isNew?: boolean
  slot?: number
}

export interface GameShopRefreshCost extends CommerceItemDto {
  balance: number | null
}

export interface GameShopRefreshState {
  version: number
  adRemaining: number
  adLimit: number
  diamondRemaining: number
  diamondLimit: number
  diamondCosts: GameShopRefreshCost[]
  diamondCost: number
  diamondCostId: number
  diamondBalance: number | null
  nextRefreshTime: number
  periodNew: boolean
  remindUnsold: boolean
  remindAd: boolean
  showIntro: boolean
  adId: number
}

export interface GameShopCatalogDto {
  shopId: number
  shopKey: string
  label: string
  kind: 'shop' | 'rare'
  shops: GameShopTab[]
  serverTime: number
  refreshCountdown: number
  refresh: GameShopRefreshState | null
  currencies: Array<CommerceItemDto & { balanceKnown: boolean }>
  goods: GameShopGoodsDto[]
}

export interface MysteryShopDto {
  active: boolean
  serverTime: number
  activeTime?: number
  expireTime?: number
  npc: null | {
    id: number
    reward: CommerceItemDto
    bought?: boolean
    price: CommerceItemDto & { balance: number | null }
    originalPrice: number
    unitPrice: number
    unitOriginalPrice: number
    discountPercent: number
  }
}

export const useCommerceStore = defineStore('commerce', () => {
  const mall = ref<MallCatalogDto | null>(null)
  const mystery = ref<MysteryShopDto | null>(null)
  const gameShop = ref<GameShopCatalogDto | null>(null)
  const mallLoading = ref(false)
  const mysteryLoading = ref(false)
  const gameShopLoading = ref(false)
  const mysteryPurchasing = ref(false)
  const gameShopPurchasingId = ref<number | null>(null)
  const gameShopRefreshing = ref(false)
  const purchasingGoodsId = ref<number | null>(null)
  const error = ref('')
  const notice = ref('')
  let requestVersion = 0
  let gameShopRequestVersion = 0
  let mallAccountId = ''
  let mysteryAccountId = ''
  let gameShopAccountId = ''

  function isCurrent(version: number, accountId: string) {
    return version === requestVersion && String(localStorage.getItem('current_account_id') || '') === accountId
  }

  function isGameShopCurrent(version: number, accountId: string) {
    return version === gameShopRequestVersion && String(localStorage.getItem('current_account_id') || '') === accountId
  }

  function clearMessages() {
    error.value = ''
    notice.value = ''
  }

  function reset() {
    requestVersion++
    gameShopRequestVersion++
    mall.value = null
    mystery.value = null
    gameShop.value = null
    mallAccountId = ''
    mysteryAccountId = ''
    gameShopAccountId = ''
    mallLoading.value = false
    mysteryLoading.value = false
    gameShopLoading.value = false
    purchasingGoodsId.value = null
    gameShopPurchasingId.value = null
    gameShopRefreshing.value = false
    mysteryPurchasing.value = false
    clearMessages()
  }

  async function mergeDiamondBalance(accountId: string, catalog: MallCatalogDto) {
    const diamond = catalog.currencies.find(currency => currency.id === 1004)
    if (!diamond)
      return

    try {
      const response = await api.get('/api/diamond', {
        headers: { 'x-account-id': accountId },
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        return
      const balance = Number(response.data.data?.diamond)
      if (!Number.isFinite(balance) || balance < 0)
        return

      catalog.currencies = catalog.currencies.map(currency => currency.id === 1004
        ? { ...currency, count: balance, balanceKnown: true }
        : currency)
      catalog.goods = catalog.goods.map(goods => goods.price.id === 1004
        ? { ...goods, price: { ...goods.price, balance } }
        : goods)
    }
    catch {
      // Keep the catalog usable if the optional balance refresh is unavailable.
    }
  }

  async function fetchMall(accountId: string, slotType = 1, propsShop = false) {
    const id = String(accountId || '').trim()
    if (!id) {
      reset()
      return
    }
    const version = ++requestVersion
    if (mallAccountId !== id || mall.value?.slotType !== slotType || !!mall.value?.shopId !== propsShop)
      mall.value = null
    mallAccountId = id
    mallLoading.value = true
    mysteryLoading.value = false
    clearMessages()
    try {
      const response = await api.get(propsShop ? '/api/props-shop' : '/api/game-mall', {
        headers: { 'x-account-id': id },
        params: propsShop ? undefined : { slotType, subSlotType: 1 },
        skipErrorToast: true,
      } as any)
      if (!isCurrent(version, id))
        return
      if (!response.data?.ok)
        throw new Error(getApiErrorMessage(response.data, '商城加载失败'))
      const catalog = response.data.data as MallCatalogDto
      await mergeDiamondBalance(id, catalog)
      if (!isCurrent(version, id))
        return
      mall.value = catalog
    }
    catch (cause: any) {
      if (!isCurrent(version, id))
        return
      error.value = getApiErrorMessage(cause, '商城加载失败')
    }
    finally {
      if (isCurrent(version, id))
        mallLoading.value = false
    }
  }

  async function purchaseMall(accountId: string, goods: MallGoodsDto, count: number) {
    const id = String(accountId || '').trim()
    if (!id || purchasingGoodsId.value !== null)
      return false
    const slotType = mall.value?.slotType || 1
    const propsShop = mall.value?.shopId === 4
    const version = requestVersion
    purchasingGoodsId.value = goods.id
    clearMessages()
    try {
      const response = await api.post(propsShop ? '/api/props-shop/purchase' : '/api/game-mall/purchase', {
        goodsId: goods.id,
        expectedPrice: { id: goods.price.id, count: goods.price.count, rewards: goods.rewards.map(item => ({ id: item.id, count: item.count })) },
        ...(propsShop ? { expectedOffer: { price: { id: goods.price.id, count: goods.price.count }, rewards: goods.rewards.map(item => ({ id: item.id, count: item.count })) } } : {}),
        slotType,
        count,
      }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        throw new Error(getApiErrorMessage(response.data, '购买失败'))
      if (String(localStorage.getItem('current_account_id') || '') !== id)
        return false
      const catalog = response.data.data.catalog as MallCatalogDto | null
      if (catalog)
        await mergeDiamondBalance(id, catalog)
      if (String(localStorage.getItem('current_account_id') || '') !== id)
        return false
      if (version === requestVersion)
        mall.value = catalog
      const rewards = (response.data.data.purchase?.rewards || [])
        .map((item: CommerceItemDto) => `${item.name} x${item.count}`)
        .join('、')
      notice.value = (rewards ? `购买成功：${rewards}` : '购买成功') + (!catalog ? '；请刷新商城确认最新状态' : '')
      return true
    }
    catch (cause: any) {
      if (String(localStorage.getItem('current_account_id') || '') === id)
        error.value = getApiErrorMessage(cause, '购买失败')
      return false
    }
    finally {
      purchasingGoodsId.value = null
    }
  }

  async function fetchMystery(accountId: string) {
    const id = String(accountId || '').trim()
    if (!id) {
      reset()
      return
    }
    const version = ++requestVersion
    if (mysteryAccountId !== id)
      mystery.value = null
    mysteryAccountId = id
    mysteryLoading.value = true
    mallLoading.value = false
    clearMessages()
    try {
      const response = await api.get('/api/mystery-shop', {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (!isCurrent(version, id))
        return
      if (!response.data?.ok)
        throw new Error(getApiErrorMessage(response.data, '神秘商人加载失败'))
      mystery.value = response.data.data
    }
    catch (cause: any) {
      if (!isCurrent(version, id))
        return
      error.value = getApiErrorMessage(cause, '神秘商人加载失败')
    }
    finally {
      if (isCurrent(version, id))
        mysteryLoading.value = false
    }
  }

  async function purchaseMystery(accountId: string, npcId: number) {
    const id = String(accountId || '').trim()
    if (!id || mysteryPurchasing.value)
      return false
    mysteryPurchasing.value = true
    clearMessages()
    try {
      const response = await api.post('/api/mystery-shop/purchase', { npcId }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        throw new Error(getApiErrorMessage(response.data, '购买失败'))
      if (String(localStorage.getItem('current_account_id') || '') !== id)
        return false
      mystery.value = response.data.data.shop
      const purchase = response.data.data.purchase as { reward?: CommerceItemDto, price?: CommerceItemDto } | undefined
      const reward = purchase?.reward
      const price = purchase?.price
      if (reward && price)
        notice.value = `购买成功：获得 ${reward.name} x${reward.count}，花费 ${price.count.toLocaleString()} ${price.name}`
      else if (reward)
        notice.value = `购买成功：获得 ${reward.name} x${reward.count}`
      else
        notice.value = '购买成功'
      return true
    }
    catch (cause: any) {
      if (String(localStorage.getItem('current_account_id') || '') === id)
        error.value = getApiErrorMessage(cause, '购买失败')
      return false
    }
    finally {
      mysteryPurchasing.value = false
    }
  }

  async function fetchGameShop(accountId: string, shopId = 2) {
    const id = String(accountId || '').trim()
    if (!id) {
      reset()
      return
    }
    const version = ++gameShopRequestVersion
    const wantedShop = Number(shopId) || 2
    if (gameShopAccountId !== id || gameShop.value?.shopId !== wantedShop)
      gameShop.value = null
    gameShopAccountId = id
    gameShopLoading.value = true
    mallLoading.value = false
    mysteryLoading.value = false
    clearMessages()
    try {
      const response = await api.get('/api/game-shop', {
        headers: { 'x-account-id': id },
        params: { shopId: wantedShop },
        skipErrorToast: true,
      } as any)
      if (!isGameShopCurrent(version, id))
        return
      if (!response.data?.ok)
        throw new Error(getApiErrorMessage(response.data, '商店加载失败'))
      gameShop.value = response.data.data as GameShopCatalogDto
    }
    catch (cause: any) {
      if (!isGameShopCurrent(version, id))
        return
      error.value = getApiErrorMessage(cause, '商店加载失败')
    }
    finally {
      if (isGameShopCurrent(version, id))
        gameShopLoading.value = false
    }
  }

  async function purchaseGameShopGoods(accountId: string, goods: GameShopGoodsDto, count: number) {
    const id = String(accountId || '').trim()
    const shop = gameShop.value
    if (!id || !shop || gameShopPurchasingId.value !== null)
      return false
    const version = gameShopRequestVersion
    gameShopPurchasingId.value = goods.id
    clearMessages()
    const expectedOffer: any = {
      price: { id: goods.price.id, count: goods.price.count },
      rewards: goods.rewards.map(item => ({ id: item.id, count: item.count })),
    }
    if (shop.refresh)
      expectedOffer.version = shop.refresh.version
    try {
      const response = await api.post('/api/game-shop/purchase', {
        shopId: shop.shopId,
        goodsId: goods.id,
        count,
        expectedOffer,
      }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        throw new Error(getApiErrorMessage(response.data, '购买失败'))
      if (String(localStorage.getItem('current_account_id') || '') !== id)
        return false
      const catalog = response.data.data.catalog as GameShopCatalogDto | null
      if (version === gameShopRequestVersion && catalog)
        gameShop.value = catalog
      const rewards = (response.data.data.purchase?.rewards || [])
        .map((item: CommerceItemDto) => `${item.name} x${item.count}`)
        .join('、')
      notice.value = (rewards ? `购买成功：${rewards}` : '购买成功') + (!catalog ? '；请刷新商店确认最新状态' : '')
      return true
    }
    catch (cause: any) {
      if (String(localStorage.getItem('current_account_id') || '') === id)
        error.value = getApiErrorMessage(cause, '购买失败')
      return false
    }
    finally {
      gameShopPurchasingId.value = null
    }
  }

  async function refreshGameShop(accountId: string) {
    const id = String(accountId || '').trim()
    const shop = gameShop.value
    if (!id || !shop?.refresh || gameShopRefreshing.value)
      return false
    gameShopRefreshing.value = true
    clearMessages()
    try {
      const response = await api.post('/api/game-shop/refresh', {
        shopId: shop.shopId,
        version: shop.refresh.version,
      }, {
        headers: { 'x-account-id': id },
        skipErrorToast: true,
      } as any)
      if (!response.data?.ok)
        throw new Error(getApiErrorMessage(response.data, '刷新失败'))
      if (String(localStorage.getItem('current_account_id') || '') !== id)
        return false
      const catalog = response.data.data.catalog as GameShopCatalogDto | null
      if (catalog)
        gameShop.value = catalog
      notice.value = '稀有商店已刷新'
      return true
    }
    catch (cause: any) {
      if (String(localStorage.getItem('current_account_id') || '') === id)
        error.value = getApiErrorMessage(cause, '刷新失败')
      return false
    }
    finally {
      gameShopRefreshing.value = false
    }
  }

  return {
    mall,
    mystery,
    gameShop,
    mallLoading,
    mysteryLoading,
    gameShopLoading,
    mysteryPurchasing,
    gameShopPurchasingId,
    gameShopRefreshing,
    purchasingGoodsId,
    error,
    notice,
    reset,
    clearMessages,
    fetchMall,
    purchaseMall,
    fetchMystery,
    purchaseMystery,
    fetchGameShop,
    purchaseGameShopGoods,
    refreshGameShop,
  }
})
