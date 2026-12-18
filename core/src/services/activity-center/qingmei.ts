export {};

function createQingMeiActivityService(deps: any) {
    const {
        types,
        sendMsgAsync,
        GatewayError,
        getBag,
        getBagItems,
        getMutantEffectsByIds,
        getActivityWindows,
        getSystemDateKey,
        reportActivityShare,
        int64String,
        int64Number,
        bytesToText,
        itemDto,
        textContent,
        businessError,
        positiveDecimal,
        activityWindowIsActive,
        serializeMutation,
        getActivityCenterSnapshot,
    } = deps;

    // 同一套协议在不同日期活动里会换活动 ID、种子/果实物品与每日礼包 grant_id。
    // 2026121700 是 12 月的“琼酿换万金”（黑布林），协议字段沿用青梅系列。
    const QINGMEI_SETS = [
        { groupId: '2026081200', dailyId: '2026081201', brewId: '2026081202', itemId: 41221, grantId: 3, fallbackName: '青酿换万金', shareSource: 11, shareDoc: 215, itemName: '青梅', wineName: '青梅酿' },
        { groupId: '2026121700', dailyId: '2026121701', brewId: '2026121702', itemId: 40017, grantId: 5, fallbackName: '琼酿换万金', shareSource: 32, shareDoc: 216, itemName: '黑布林', wineName: '紫琼酿' },
    ];
    async function currentQingMeiSet() {
        try {
            const windows = await getActivityWindows();
            for (const item of QINGMEI_SETS) {
                if (windows.some((activity: any) => (
                    [item.groupId, item.dailyId, item.brewId].includes(String(activity?.id || ''))
                    && activityWindowIsActive(activity)
                ))) return item;
            }
        } catch {}
        return QINGMEI_SETS[0];
    }
    const QUERY_QINGMEI_OPERATE_TYPE = 7;
    const CLAIM_QINGMEI_SEED_OPERATE_TYPE = 4;
    const START_QINGMEI_BREW_OPERATE_TYPE = 14;
    const CONTINUE_QINGMEI_BREW_OPERATE_TYPE = 15;
    const SELL_QINGMEI_BREW_OPERATE_TYPE = 16;
    const QINGMEI_SHARED_SETTLEMENT_MODE = 2;
    const QINGMEI_DAILY_ALREADY_CLAIMED_CODE = 1034014;
    let qingMeiSeedClaimedDateKey = '';

    async function operateQingMei(requestType: any, payload: any, expectedErrorCodes: number[] = []): Promise<any> {
        const body = Buffer.from(requestType.encode(requestType.create(payload)).finish());
        const { body: replyBody } = await sendMsgAsync(
            'gamepb.activitypb.ActivityService',
            'Operate',
            body,
            { expectedErrorCodes },
        );
        return types.ActivityOperateReply.decode(replyBody);
    }

    async function queryQingMeiReply(set: any): Promise<any> {
        return operateQingMei(types.QueryActivityRequest, {
            activity_id: set.brewId,
            operate_type: QUERY_QINGMEI_OPERATE_TYPE,
        });
    }

    function qingMeiIngredients(bagReply: any, itemId: number): any[] {
        return getBagItems(bagReply)
            .filter((item: any) => int64Number(item?.id) === itemId && BigInt(int64String(item?.count)) > 0n)
            .map((item: any) => {
                const mutantTypes = (Array.isArray(item?.mutant_types) ? item.mutant_types : (Array.isArray(item?.mutantTypes) ? item.mutantTypes : []))
                    .map(int64String)
                    .filter((value: string) => value !== '0');
                const mutantEffects = getMutantEffectsByIds(mutantTypes);
                const uid = int64String(item?.uid);
                return {
                    ...itemDto(item),
                    uid,
                    mutantTypes,
                    mutantEffects,
                    mutantTypeNames: mutantEffects.map((effect: any) => effect.name),
                    key: `${uid}:${mutantTypes.join(',')}`,
                };
            });
    }

    function qingMeiDto(reply: any, ingredients: any[] | null = null, set: any = QINGMEI_SETS[0]) {
        const activity = reply?.data?.activity;
        const brew = reply?.data?.qingmei_brew || {};
        const quote = reply?.qingmei_quote || reply?.data?.qingmei_quote || null;
        const dailySeed = reply?.data?.qingmei_daily_seed || null;
        const currentRound = int64Number(brew.current_round);
        const started = int64Number(brew.base_gold) > 0;
        const maxRounds = Math.max(1, int64Number(brew.max_rounds) || 3);
        const quotePrices = (Array.isArray(brew.quote_prices) ? brew.quote_prices : []).map(int64String);
        const quoteTotals = (Array.isArray(brew.quote_totals) ? brew.quote_totals : []).map(int64String);
        const rules = textContent(activity?.extra);
        const dailySeedClaimed = qingMeiSeedClaimedDateKey === getSystemDateKey() || !!dailySeed?.claimed;
        return {
            activityId: int64String(activity?.activity_id) === '0' ? set.brewId : int64String(activity?.activity_id),
            dailyActivityId: set.dailyId,
            name: bytesToText(activity?.name) || set.fallbackName,
            itemName: set.itemName,
            wineName: set.wineName,
            startTime: int64String(activity?.begin_time),
            endTime: int64String(activity?.end_time),
            rules,
            ingredient: itemDto({ item_id: set.itemId, count: ingredients?.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString() || '0' }),
            ingredients: ingredients || [],
            balance: ingredients === null ? null : ingredients.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString(),
            balanceKnown: ingredients !== null,
            baseGold: int64String(brew.base_gold),
            basePrice: int64String(brew.base_price),
            guaranteedPrice: int64String(brew.guaranteed_price),
            currentRound,
            started,
            maxRounds,
            finished: !!brew.finished,
            quotePrices,
            quoteTotals,
            quote: quote ? {
                round: int64Number(quote.round),
                unitPrice: int64String(quote.unit_price),
                totalGold: int64String(quote.total_gold),
                doubled: !!quote.doubled,
            } : null,
            dailySeed: {
                claimed: dailySeedClaimed,
                grantId: dailySeed ? int64String(dailySeed?.grant?.grant_id) : String(set.grantId),
                reward: itemDto(dailySeed?.grant?.item),
            },
            actions: {
                claimSeed: { enabled: !dailySeedClaimed, available: !dailySeedClaimed },
                start: { enabled: ingredients === null || ingredients.length > 0, available: ingredients === null || ingredients.length > 0 },
                continue: { enabled: currentRound < maxRounds && !brew.finished && int64Number(brew.base_gold) > 0, available: currentRound < maxRounds && !brew.finished && int64Number(brew.base_gold) > 0 },
                settle: { enabled: quoteTotals.length > 0 || !!brew.finished, available: quoteTotals.length > 0 || !!brew.finished },
            },
        };
    }

    async function getCurrentQingMeiActivity() {
        const set = await currentQingMeiSet();
        const activityWindows = await getActivityWindows();
        const qingMeiWindow = activityWindows.find((activity: any) => (
            [set.dailyId, set.brewId, set.groupId].includes(String(activity?.id || ''))
            && activityWindowIsActive(activity)
        ));
        if (!qingMeiWindow) return null;

        const reply = await queryQingMeiReply(set);
        let ingredients: any[] | null = null;
        try {
            ingredients = qingMeiIngredients(await getBag(), set.itemId);
        } catch {}
        const dto = qingMeiDto(reply, ingredients, set);
        // Operate 查询回包对 2026121701 不携带每日种子状态，用 GetGroup 补一次已领取标记。
        try {
            const groupBody = types.GetGroupRequest.encode({ group_id: set.groupId }).finish();
            const groupReply = types.GetGroupReply.decode((await sendMsgAsync('gamepb.activitypb.ActivityService', 'GetGroup', groupBody)).body).group;
            const dailyChild = (groupReply?.children || []).find((child: any) => String(child?.activity?.activity_id) === set.dailyId);
            const seed = dailyChild?.qingmei_daily_seed;
            if (seed) {
                dto.dailySeed = {
                    claimed: !!seed.claimed,
                    grantId: seed.grant ? int64String(seed.grant.grant_id) : String(set.grantId),
                    reward: itemDto(seed.grant?.item),
                };
                dto.actions.claimSeed = { enabled: !seed.claimed, available: !seed.claimed };
            }
        } catch {}
        return dto;
    }

    async function claimQingMeiDailySeed() {
        return serializeMutation(async () => {
            const set = await currentQingMeiSet();
            let reply: any = null;
            let alreadyClaimed = false;
            try {
                reply = await operateQingMei(types.ClaimQingMeiDailySeedRequest, {
                    activity_id: set.dailyId,
                    operate_type: CLAIM_QINGMEI_SEED_OPERATE_TYPE,
                    params: { grant_id: set.grantId },
                }, [QINGMEI_DAILY_ALREADY_CLAIMED_CODE]);
            } catch (error: any) {
                if (!(error instanceof GatewayError) || error.code !== QINGMEI_DAILY_ALREADY_CLAIMED_CODE) {
                    throw error;
                }
                alreadyClaimed = true;
            }
            qingMeiSeedClaimedDateKey = getSystemDateKey();
            return {
                rewards: (Array.isArray(reply?.rewards) ? reply.rewards : []).map(itemDto),
                message: alreadyClaimed ? `今日${set.itemName}种子已经领取，无需重复领取` : `${set.itemName}种子领取成功`,
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function startQingMeiBrew(input: unknown) {
        return serializeMutation(async () => {
            const set = await currentQingMeiSet();
            const bagReply = await getBag();
            const candidates = qingMeiIngredients(bagReply, set.itemId);
            let requested: any[];
            if (Array.isArray(input)) {
                requested = input;
            } else {
                const legacyCount = positiveDecimal(input, 'INVALID_QINGMEI_COUNT', 'count');
                const candidate = candidates.find((item: any) => BigInt(item.count) >= BigInt(legacyCount));
                requested = [{ uid: candidate?.uid, count: legacyCount }];
            }
            if (requested.length === 0) throw businessError('INVALID_QINGMEI_INGREDIENTS', `至少选择一组${set.itemName}`);
            const seenUids = new Set<string>();
            const ingredients = requested.map((entry: any) => {
                const uid = positiveDecimal(entry?.uid, 'INVALID_QINGMEI_UID', 'uid');
                const count = positiveDecimal(entry?.count, 'INVALID_QINGMEI_COUNT', 'count');
                if (seenUids.has(uid)) throw businessError('DUPLICATE_QINGMEI_UID', `${set.itemName} UID ${uid} 重复`);
                seenUids.add(uid);
                const candidate = candidates.find((item: any) => item.uid === uid);
                if (!candidate || BigInt(candidate.count) < BigInt(count)) {
                    throw businessError('INSUFFICIENT_QINGMEI', `${set.itemName} UID ${uid} 数量不足`);
                }
                return { uid, count };
            });
            const totalCount = ingredients.reduce((sum: bigint, item: any) => sum + BigInt(item.count), 0n).toString();
            const reply = await operateQingMei(types.StartQingMeiBrewRequest, {
                activity_id: set.brewId,
                operate_type: START_QINGMEI_BREW_OPERATE_TYPE,
                params: { ingredients },
            });
            return {
                activity: qingMeiDto(reply, null, set),
                message: `已投入 ${totalCount} 个${set.itemName}开始酿造`,
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function continueQingMeiBrew() {
        return serializeMutation(async () => {
            const set = await currentQingMeiSet();
            const reply = await operateQingMei(types.ContinueQingMeiBrewRequest, {
                activity_id: set.brewId,
                operate_type: CONTINUE_QINGMEI_BREW_OPERATE_TYPE,
                params: {},
            });
            const quote = reply?.qingmei_quote || reply?.data?.qingmei_quote;
            return {
                quote: quote ? {
                    round: int64Number(quote.round),
                    unitPrice: int64String(quote.unit_price),
                    totalGold: int64String(quote.total_gold),
                    doubled: !!quote.doubled,
                } : null,
                message: quote ? `第 ${int64Number(quote.round)} 轮报价：${int64String(quote.total_gold)} 金豆豆${quote.doubled ? '（价格翻倍暴击）' : ''}` : '酿造进度已更新',
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    async function settleQingMeiBrew() {
        return serializeMutation(async () => {
            const set = await currentQingMeiSet();
            // 只向服务端上报分享结果，不拉起微信/系统分享面板；分享上报成功后按 1.5 倍结算。
            const shareReply = await reportActivityShare(set.shareSource, set.shareDoc);
            const shareResult = shareReply?.result
                ? Buffer.from(shareReply.result).toString('utf8')
                : '';
            const reply = await operateQingMei(types.SettleQingMeiBrewRequest, {
                activity_id: set.brewId,
                operate_type: SELL_QINGMEI_BREW_OPERATE_TYPE,
                params: { settlement_mode: QINGMEI_SHARED_SETTLEMENT_MODE },
            });
            const settlement = reply?.qingmei_settlement || null;
            const settlementReward = settlement?.reward ? [itemDto(settlement.reward)] : [];
            const rewardText = settlementReward.length > 0
                ? settlementReward.map((item: any) => `${item.name} ×${item.count}`).join('、')
                : `${int64String(settlement?.total_gold)} 金豆豆`;
            return {
                rewards: settlementReward.length > 0 ? settlementReward : (Array.isArray(reply.rewards) ? reply.rewards : []).map(itemDto),
                settlement: settlement ? {
                    mode: int64Number(settlement.settlement_mode),
                    totalGold: int64String(settlement.total_gold),
                } : { mode: QINGMEI_SHARED_SETTLEMENT_MODE, totalGold: '0' },
                share: { reported: true, result: shareResult.slice(0, 200) },
                message: settlement
                    ? `分享出售成功（1.5倍），获得 ${rewardText}`
                    : `${set.wineName}已按分享奖励出售（1.5倍）`,
                snapshot: await getActivityCenterSnapshot(),
            };
        });
    }

    return {
        getCurrentQingMeiActivity,
        claimQingMeiDailySeed,
        startQingMeiBrew,
        continueQingMeiBrew,
        settleQingMeiBrew,
    };
}

module.exports = { createQingMeiActivityService };
