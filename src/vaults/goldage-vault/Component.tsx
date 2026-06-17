"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { BadgeCheck, Coins, Flame, Gauge, HandCoins, LockKeyhole, RefreshCcw, ShieldCheck, Timer, Unlock, Wallet } from "lucide-react";
import type { ActionAvailabilityStage, Address, VaultComponentProps } from "@/src/sdk";
import {
  erc20Abi,
  formatPercentBps,
  formatTokenAmount,
  handleTxError,
  isActionAvailableForPhase,
  parseTokenAmount,
  readTaxVaultHostContext,
  useFlapSdk,
} from "@/src/sdk";
import { AddressLink, Alert, Button, Card, CardContent, CardHeader, CardTitle, DetailTile, Input, Metric, StatusBadge, TxButton } from "@/src/ui";
import type { TxButtonState } from "@/src/ui";
import { vaultAbi } from "./VaultABI";

type PositionTuple = readonly [
  originalAmount: bigint,
  bookPrincipal: bigint,
  effectiveAmount: bigint,
  rewardDebt: bigint,
  pendingXaut: bigint,
  compoundedXaut: bigint,
  startedAt: bigint,
  lastSyncedAt: bigint,
  active: boolean,
  everStaked: boolean,
];

type ActionKey = "stake-pass" | "claim-voucher" | "stake" | "claim-staking" | "claim-realtime" | "unlock";

interface PositionInfo {
  originalAmount: bigint;
  bookPrincipal: bigint;
  effectiveAmount: bigint;
  pendingXaut: bigint;
  compoundedXaut: bigint;
  startedAt: bigint;
  active: boolean;
  everStaked: boolean;
}

interface VaultSnapshot {
  stakeToken: Address;
  tokenDecimals: number;
  tokenTotalSupply: bigint;
  tokenBalance: bigint;
  allowance: bigint;
  stakePassBurnAmount: bigint;
  claimVoucherBurnAmount: bigint;
  minimumStakeAmount: bigint;
  earlyUnlockWindow: bigint;
  earlyUnlockPenaltyBps: bigint;
  taxRateBps: bigint;
  realtimeXautBps: bigint;
  hasStakePass: boolean;
  claimVouchers: bigint;
  hasClaimVoucherEver: boolean;
  hasClaimedStakingDividend: boolean;
  realtimePendingXaut: bigint;
  cumulativeClaimedXaut: bigint;
  firstHoldingAt: bigint;
  pendingStakingXaut: bigint;
  currentWeightBps: bigint;
  position: PositionInfo;
  stakingPoolXaut: bigint;
  realtimePoolXaut: bigint;
  realtimeXautLast24h: bigint;
  stakingXautLast24h: bigint;
  buybackPoolAvailable: bigint;
  totalEffectiveStake: bigint;
  totalOriginalStaked: bigint;
  totalTaxReported: bigint;
  totalStakingXautDeposited: bigint;
  totalRealtimeXautDeposited: bigint;
  estimatedStakingAprBps: bigint;
  realtimeSettlementInterval: bigint;
  lastRealtimeSettlementAt: bigint;
  xautUsdPerGram: bigint;
  xautCnyPerGram: bigint;
  xautPriceUpdatedAt: bigint;
  buybackPoolDeposited: bigint;
  buybackPoolUsed: bigint;
  lastBuybackAt: bigint;
  lastBuybackAssetUsed: bigint;
  lastBuybackStakeTokens: bigint;
  lastBuybackAveragePrice: bigint;
  buybackCount: bigint;
  totalBuybackStakeTokens: bigint;
  currentDefenseTriggered: boolean;
  totalBurnedStakeTokens: bigint;
}

const actionStage: ActionAvailabilityStage = "both";
const XAUT_DECIMALS = 18;

function toPosition(tuple: PositionTuple): PositionInfo {
  return {
    originalAmount: tuple[0],
    bookPrincipal: tuple[1],
    effectiveAmount: tuple[2],
    pendingXaut: tuple[4],
    compoundedXaut: tuple[5],
    startedAt: tuple[6],
    active: tuple[8],
    everStaked: tuple[9],
  };
}

function emptyPosition(): PositionInfo {
  return {
    originalAmount: 0n,
    bookPrincipal: 0n,
    effectiveAmount: 0n,
    pendingXaut: 0n,
    compoundedXaut: 0n,
    startedAt: 0n,
    active: false,
    everStaked: false,
  };
}

function toTimestampMs(seconds?: bigint) {
  if (!seconds || seconds <= 0n) return undefined;
  return Number(seconds) * 1000;
}

function formatDateTime(seconds?: bigint) {
  if (!seconds || seconds <= 0n) return "-";
  return new Date(Number(seconds) * 1000).toLocaleString();
}

function safeBpsShare(amount: bigint, total: bigint) {
  return total > 0n ? (amount * 10_000n) / total : 0n;
}

function isTxBusy(state: TxButtonState) {
  return ["validating", "approving", "approval_confirming", "simulating", "writing", "confirming"].includes(state);
}

export default function GoldAgeVault(_props: VaultComponentProps) {
  const sdk = useFlapSdk();
  const { context, i18n } = sdk;
  const t = i18n.t;
  const host = readTaxVaultHostContext(context.host);
  const [snapshot, setSnapshot] = useState<VaultSnapshot | null>(null);
  const [stakeAmount, setStakeAmount] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [activeAction, setActiveAction] = useState<ActionKey | null>(null);
  const [txState, setTxState] = useState<TxButtonState>("idle");
  const [now, setNow] = useState(() => Date.now());

  const marketPhase = host.marketPhase;
  const writesAvailable = isActionAvailableForPhase(actionStage, marketPhase);
  const riskLevel = host.vaultInfo?.riskLevel ?? host.taxInfo?.vaultInfo?.riskLevel ?? null;
  const riskLabel =
    riskLevel === 1
      ? t("risk.low")
      : riskLevel === 2
        ? t("risk.lowMedium")
        : riskLevel === 3
          ? t("risk.medium")
          : riskLevel === 4
            ? t("risk.high")
            : riskLevel === 0
              ? t("risk.unverified")
              : t("risk.missing");
  const riskTone = riskLevel === null || riskLevel === 0 || riskLevel >= 4 ? "danger" : riskLevel >= 3 ? "warning" : "success";
  const marketPhaseLabel =
    marketPhase === "internal-market"
      ? t("phase.internal")
      : marketPhase === "dex-listed"
        ? t("phase.dex")
        : t("phase.unknown");
  const txErrorMessages = useMemo(
    () => ({
      userRejected: t("errors.userRejected"),
      walletDisconnected: t("errors.walletDisconnected"),
      insufficientFunds: t("errors.insufficientFunds"),
      simulationFailed: t("errors.simulationFailed"),
      reverted: t("errors.txReverted"),
      unknown: t("errors.txFailed"),
    }),
    [t],
  );
  const readErrorMessages = useMemo(
    () => ({
      ...txErrorMessages,
      simulationFailed: t("errors.readFailed"),
      reverted: t("errors.readFailed"),
      unknown: t("errors.readFailed"),
    }),
    [t, txErrorMessages],
  );

  const tokenDecimals = snapshot?.tokenDecimals ?? 18;
  const xautDecimals = XAUT_DECIMALS;
  const parsedStakeAmount = useMemo(() => {
    if (!stakeAmount.trim()) return 0n;
    try {
      return parseTokenAmount(stakeAmount, tokenDecimals);
    } catch {
      return 0n;
    }
  }, [stakeAmount, tokenDecimals]);
  const position = snapshot?.position ?? emptyPosition();
  const noPenaltyAt = position.startedAt > 0n && snapshot ? position.startedAt + snapshot.earlyUnlockWindow : 0n;
  const secondsUntilNoPenalty = noPenaltyAt > 0n ? Math.max(0, Number(noPenaltyAt) - Math.floor(now / 1000)) : 0;
  const secondsToNextWeight = secondsUntilNextWeight(position.startedAt, now);
  const currentWeightBps = position.active ? snapshot?.currentWeightBps ?? 0n : 0n;
  const currentStakeAmount = position.active ? position.originalAmount : 0n;
  const userStakeShareBps = snapshot ? safeBpsShare(position.effectiveAmount, snapshot.totalEffectiveStake) : 0n;
  const userHolderShareBps = snapshot ? safeBpsShare(snapshot.tokenBalance, snapshot.tokenTotalSupply) : 0n;
  const firstHoldingAt = snapshot?.firstHoldingAt ?? 0n;
  const holdingDays = firstHoldingAt > 0n ? Math.max(0, Math.floor((Math.floor(now / 1000) - Number(firstHoldingAt)) / 86400)) : 0;
  const holdingLevel = getHoldingLevel(holdingDays);
  const nextSettlementAt =
    snapshot && snapshot.lastRealtimeSettlementAt > 0n ? snapshot.lastRealtimeSettlementAt + snapshot.realtimeSettlementInterval : 0n;
  const secondsToNextSettlement =
    nextSettlementAt > 0n ? Math.max(0, Number(nextSettlementAt) - Math.floor(now / 1000)) : 0;
  const canBurnStakePass = Boolean(snapshot && !snapshot.hasStakePass && !position.everStaked);
  const canStake = Boolean(snapshot?.hasStakePass && !position.active && !position.everStaked);
  const canBurnClaimVoucher = Boolean(snapshot && !snapshot.hasClaimVoucherEver);
  const stakePassNeedsApproval = Boolean(snapshot && snapshot.allowance < snapshot.stakePassBurnAmount);
  const claimVoucherNeedsApproval = Boolean(snapshot && snapshot.allowance < snapshot.claimVoucherBurnAmount);
  const stakeNeedsApproval = parsedStakeAmount > 0n && Boolean(snapshot && snapshot.allowance < parsedStakeAmount);
  const stakeAmountValid = snapshot ? parsedStakeAmount >= snapshot.minimumStakeAmount : false;
  const hasClaimableStaking = (snapshot?.pendingStakingXaut ?? 0n) > 0n;
  const hasRealtimeClaimable = (snapshot?.realtimePendingXaut ?? 0n) > 0n;
  const actionBlockedReason = !context.userAddress
    ? t("states.connectWallet")
    : sdk.wallet.isWrongNetwork
      ? t("states.wrongNetwork", undefined, { chain: sdk.wallet.requiredChainLabel })
      : !writesAvailable
        ? t("states.actionUnavailable")
        : null;
  const actionDisabled = Boolean(actionBlockedReason || isTxBusy(txState));
  const showUsedVoucherNotice = Boolean(snapshot?.hasClaimVoucherEver && (snapshot?.claimVouchers ?? 0n) === 0n);
  const lastBuybackSummary =
    snapshot && snapshot.lastBuybackAt > 0n
      ? t("buyback.lastBuybackDetail", undefined, {
          time: formatDateTime(snapshot.lastBuybackAt),
          amount: formatTokenAmount(snapshot.lastBuybackStakeTokens, tokenDecimals),
          price: formatTokenAmount(snapshot.lastBuybackAveragePrice, 18, 6),
        })
      : t("states.noBuyback");
  const activeActionState = (action: ActionKey) => (activeAction === action ? txState : "idle");

  const loadData = useCallback(async () => {
    const [
      stakeToken,
      taxRateBps,
      realtimeXautBps,
      stakePassBurnAmount,
      claimVoucherBurnAmount,
      minimumStakeAmount,
      earlyUnlockWindow,
      earlyUnlockPenaltyBps,
      stakingPoolXaut,
      realtimePoolXaut,
      realtimeXautLast24h,
      stakingXautLast24h,
      buybackPoolAvailable,
      totalEffectiveStake,
      totalOriginalStaked,
      totalTaxReported,
      totalStakingXautDeposited,
      totalRealtimeXautDeposited,
      estimatedStakingAprBps,
      realtimeSettlementInterval,
      lastRealtimeSettlementAt,
      xautUsdPerGram,
      xautCnyPerGram,
      xautPriceUpdatedAt,
      buybackPoolDeposited,
      buybackPoolUsed,
      lastBuybackAt,
      lastBuybackAssetUsed,
      lastBuybackStakeTokens,
      lastBuybackAveragePrice,
      buybackCount,
      totalBuybackStakeTokens,
      currentDefenseTriggered,
      totalBurnedStakeTokens,
    ] = await Promise.all([
      sdk.readContract<Address>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "stakeToken" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "taxRateBps" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "realtimeXautBps" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "stakePassBurnAmount" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "claimVoucherBurnAmount" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "minimumStakeAmount" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "earlyUnlockWindow" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "earlyUnlockPenaltyBps" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "stakingPoolXaut" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "realtimePoolXaut" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "realtimeXautLast24h" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "stakingXautLast24h" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "buybackPoolAvailable" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "totalEffectiveStake" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "totalOriginalStaked" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "totalTaxReported" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "totalStakingXautDeposited" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "totalRealtimeXautDeposited" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "estimatedStakingAprBps" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "realtimeSettlementInterval" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "lastRealtimeSettlementAt" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "xautUsdPerGram" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "xautCnyPerGram" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "xautPriceUpdatedAt" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "buybackPoolDeposited" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "buybackPoolUsed" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "lastBuybackAt" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "lastBuybackAssetUsed" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "lastBuybackStakeTokens" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "lastBuybackAveragePrice" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "buybackCount" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "totalBuybackStakeTokens" }),
      sdk.readContract<boolean>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "currentDefenseTriggered" }),
      sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "totalBurnedStakeTokens" }),
    ]);

    const [tokenDecimalsRaw, tokenTotalSupply] = await Promise.all([
      sdk.readContract<number>({ contract: "token", address: stakeToken, abi: erc20Abi, functionName: "decimals" }),
      sdk.readContract<bigint>({ contract: "token", address: stakeToken, abi: erc20Abi, functionName: "totalSupply" }),
    ]);

    const userReads = context.userAddress
      ? await Promise.all([
          sdk.readContract<bigint>({ contract: "token", address: stakeToken, abi: erc20Abi, functionName: "balanceOf", args: [context.userAddress] }),
          sdk.readContract<bigint>({ contract: "token", address: stakeToken, abi: erc20Abi, functionName: "allowance", args: [context.userAddress, context.vaultAddress] }),
          sdk.readContract<boolean>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "hasStakePass", args: [context.userAddress] }),
          sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "claimVouchers", args: [context.userAddress] }),
          sdk.readContract<boolean>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "hasClaimVoucherEver", args: [context.userAddress] }),
          sdk.readContract<boolean>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "hasClaimedStakingDividend", args: [context.userAddress] }),
          sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "realtimePendingXaut", args: [context.userAddress] }),
          sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "cumulativeClaimedXaut", args: [context.userAddress] }),
          sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "firstHoldingAt", args: [context.userAddress] }),
          sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "pendingStakingXaut", args: [context.userAddress] }),
          sdk.readContract<bigint>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "currentWeightBps", args: [context.userAddress] }),
          sdk.readContract<PositionTuple>({ contract: "vault", address: context.vaultAddress, abi: vaultAbi, functionName: "positions", args: [context.userAddress] }),
        ])
      : undefined;

    setSnapshot({
      stakeToken,
      tokenDecimals: tokenDecimalsRaw,
      tokenTotalSupply,
      tokenBalance: userReads?.[0] ?? 0n,
      allowance: userReads?.[1] ?? 0n,
      stakePassBurnAmount,
      claimVoucherBurnAmount,
      minimumStakeAmount,
      earlyUnlockWindow,
      earlyUnlockPenaltyBps,
      taxRateBps,
      realtimeXautBps,
      hasStakePass: userReads?.[2] ?? false,
      claimVouchers: userReads?.[3] ?? 0n,
      hasClaimVoucherEver: userReads?.[4] ?? false,
      hasClaimedStakingDividend: userReads?.[5] ?? false,
      realtimePendingXaut: userReads?.[6] ?? 0n,
      cumulativeClaimedXaut: userReads?.[7] ?? 0n,
      firstHoldingAt: userReads?.[8] ?? 0n,
      pendingStakingXaut: userReads?.[9] ?? 0n,
      currentWeightBps: userReads?.[10] ?? 0n,
      position: userReads ? toPosition(userReads[11]) : emptyPosition(),
      stakingPoolXaut,
      realtimePoolXaut,
      realtimeXautLast24h,
      stakingXautLast24h,
      buybackPoolAvailable,
      totalEffectiveStake,
      totalOriginalStaked,
      totalTaxReported,
      totalStakingXautDeposited,
      totalRealtimeXautDeposited,
      estimatedStakingAprBps,
      realtimeSettlementInterval,
      lastRealtimeSettlementAt,
      xautUsdPerGram,
      xautCnyPerGram,
      xautPriceUpdatedAt,
      buybackPoolDeposited,
      buybackPoolUsed,
      lastBuybackAt,
      lastBuybackAssetUsed,
      lastBuybackStakeTokens,
      lastBuybackAveragePrice,
      buybackCount,
      totalBuybackStakeTokens,
      currentDefenseTriggered,
      totalBurnedStakeTokens,
    });
  }, [context.userAddress, context.vaultAddress, sdk]);

  useEffect(() => {
    void loadData().catch((nextError) => setError(handleTxError(nextError, readErrorMessages)));
    const timer = setInterval(() => {
      void loadData().catch(() => undefined);
    }, 15_000);
    return () => clearInterval(timer);
  }, [loadData, readErrorMessages, sdk.refetchNonce]);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const approve = useCallback(
    async (amount: bigint) => {
      if (!snapshot) return;
      setTxState("approving");
      const hash = await sdk.writeContract({
        contract: "token",
        address: snapshot.stakeToken,
        abi: erc20Abi,
        functionName: "approve",
        args: [context.vaultAddress, amount],
      });
      setTxState("approval_confirming");
      await sdk.waitForTx(hash);
      sdk.notify.success(t("messages.approveSuccess"));
      await loadData();
    },
    [context.vaultAddress, loadData, sdk, snapshot, t],
  );

  const runAction = useCallback(
    async (action: ActionKey, task: () => Promise<void>) => {
      setError(null);
      setActiveAction(action);
      try {
        await task();
        setTxState("success");
        await loadData();
      } catch (nextError) {
        setTxState("failed");
        setError(handleTxError(nextError, txErrorMessages));
      } finally {
        setTimeout(() => {
          setActiveAction(null);
          setTxState("idle");
        }, 450);
      }
    },
    [loadData, txErrorMessages],
  );

  const stageError = useCallback(() => {
    if (!context.userAddress) return t("states.connectWallet");
    if (sdk.wallet.isWrongNetwork) return t("states.wrongNetwork", undefined, { chain: sdk.wallet.requiredChainLabel });
    if (!writesAvailable) return t("states.actionUnavailable");
    if (!snapshot) return t("states.loading");
    return null;
  }, [context.userAddress, sdk.wallet.isWrongNetwork, sdk.wallet.requiredChainLabel, snapshot, t, writesAvailable]);

  async function handleSwitchNetwork() {
    setError(null);
    try {
      await sdk.wallet.switchChain();
    } catch (nextError) {
      setError(handleTxError(nextError, txErrorMessages));
    }
  }

  async function handleStakePass() {
    const reason = stageError();
    if (reason) {
      setError(reason);
      return;
    }
    if (!snapshot || !canBurnStakePass) {
      setError(t("errors.stakePassUnavailable"));
      return;
    }
    await runAction("stake-pass", async () => {
      if (stakePassNeedsApproval) {
        await approve(snapshot.stakePassBurnAmount);
        return;
      }
      setTxState("simulating");
      const simulation = await sdk.simulateContract({
        contract: "vault",
        address: context.vaultAddress,
        abi: vaultAbi,
        functionName: "burnForStakePass",
      });
      setTxState("writing");
      const hash = await sdk.writeContract(simulation.request);
      setTxState("confirming");
      await sdk.waitForTx(hash);
      sdk.notify.success(t("messages.stakePassSuccess"));
    });
  }

  async function handleClaimVoucher() {
    const reason = stageError();
    if (reason) {
      setError(reason);
      return;
    }
    if (!snapshot || !canBurnClaimVoucher) {
      setError(t("errors.voucherUnavailable"));
      return;
    }
    await runAction("claim-voucher", async () => {
      if (claimVoucherNeedsApproval) {
        await approve(snapshot.claimVoucherBurnAmount);
        return;
      }
      setTxState("simulating");
      const simulation = await sdk.simulateContract({
        contract: "vault",
        address: context.vaultAddress,
        abi: vaultAbi,
        functionName: "burnForClaimVoucher",
      });
      setTxState("writing");
      const hash = await sdk.writeContract(simulation.request);
      setTxState("confirming");
      await sdk.waitForTx(hash);
      sdk.notify.success(t("messages.voucherSuccess"));
    });
  }

  async function handleStake() {
    const reason = stageError();
    if (reason) {
      setError(reason);
      return;
    }
    if (!snapshot || !canStake) {
      setError(t("errors.stakeUnavailable"));
      return;
    }
    if (!stakeAmountValid) {
      setError(t("errors.stakeAmountTooSmall"));
      return;
    }
    if (snapshot.tokenBalance < parsedStakeAmount) {
      setError(t("errors.insufficientBalance"));
      return;
    }
    await runAction("stake", async () => {
      if (stakeNeedsApproval) {
        await approve(parsedStakeAmount);
        return;
      }
      setTxState("simulating");
      const simulation = await sdk.simulateContract({
        contract: "vault",
        address: context.vaultAddress,
        abi: vaultAbi,
        functionName: "stake",
        args: [parsedStakeAmount],
      });
      setTxState("writing");
      const hash = await sdk.writeContract(simulation.request);
      setTxState("confirming");
      await sdk.waitForTx(hash);
      sdk.notify.success(t("messages.stakeSuccess"));
      setStakeAmount("");
    });
  }

  async function handleClaimStaking() {
    const reason = stageError();
    if (reason) {
      setError(reason);
      return;
    }
    if (!snapshot?.claimVouchers || !hasClaimableStaking) {
      setError(t("errors.noStakingClaim"));
      return;
    }
    await runAction("claim-staking", async () => {
      setTxState("simulating");
      const simulation = await sdk.simulateContract({
        contract: "vault",
        address: context.vaultAddress,
        abi: vaultAbi,
        functionName: "claimStakingDividend",
      });
      setTxState("writing");
      const hash = await sdk.writeContract(simulation.request);
      setTxState("confirming");
      await sdk.waitForTx(hash);
      sdk.notify.success(t("messages.claimSuccess"));
    });
  }

  async function handleClaimRealtime() {
    const reason = stageError();
    if (reason) {
      setError(reason);
      return;
    }
    if (!hasRealtimeClaimable) {
      setError(t("errors.noRealtimeClaim"));
      return;
    }
    await runAction("claim-realtime", async () => {
      setTxState("simulating");
      const simulation = await sdk.simulateContract({
        contract: "vault",
        address: context.vaultAddress,
        abi: vaultAbi,
        functionName: "claimRealtimeXaut",
      });
      setTxState("writing");
      const hash = await sdk.writeContract(simulation.request);
      setTxState("confirming");
      await sdk.waitForTx(hash);
      sdk.notify.success(t("messages.claimSuccess"));
    });
  }

  async function handleUnlock() {
    const reason = stageError();
    if (reason) {
      setError(reason);
      return;
    }
    if (!position.active) {
      setError(t("errors.unlockUnavailable"));
      return;
    }
    await runAction("unlock", async () => {
      setTxState("simulating");
      const simulation = await sdk.simulateContract({
        contract: "vault",
        address: context.vaultAddress,
        abi: vaultAbi,
        functionName: "unlock",
      });
      setTxState("writing");
      const hash = await sdk.writeContract(simulation.request);
      setTxState("confirming");
      await sdk.waitForTx(hash);
      sdk.notify.success(t("messages.unlockSuccess"));
    });
  }

  return (
    <div className="w-full space-y-4">
      <Card className="overflow-hidden rounded-[18px] border-white/10 bg-gradient-to-b from-[#101721] to-[#080b10]">
        <CardHeader className="gap-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Coins className="h-5 w-5 text-[#f0b90b]" />
                <CardTitle>{t("title")}</CardTitle>
              </div>
              <p className="mt-2 max-w-2xl text-sm font-medium leading-6 text-[#9facbf]">{t("subtitle")}</p>
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <StatusBadge tone={riskTone}>{riskLabel}</StatusBadge>
              <StatusBadge tone={writesAvailable ? "success" : "warning"}>{marketPhaseLabel}</StatusBadge>
              <StatusBadge tone={snapshot?.currentDefenseTriggered ? "warning" : "neutral"}>
                {snapshot?.currentDefenseTriggered ? t("states.defenseTriggered") : t("states.defenseStandby")}
              </StatusBadge>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {riskLevel === null ? <Alert tone="danger">{t("notices.riskMissing")}</Alert> : null}
          {actionBlockedReason ? <Alert tone="warning">{actionBlockedReason}</Alert> : null}
          {error ? <Alert tone="danger">{error}</Alert> : null}

          <div className="grid gap-3 lg:grid-cols-[1.18fr_0.82fr]">
            <div className="rounded-[14px] border border-white/10 bg-black/25 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge tone="neutral">{t("badges.tax")}</StatusBadge>
                <StatusBadge tone="success">{t("badges.xaut")}</StatusBadge>
                <StatusBadge tone="warning">{t("badges.buyback")}</StatusBadge>
              </div>
              <div className="mt-4 grid gap-2 sm:grid-cols-[1fr_auto_1fr_auto_1fr]">
                <FlowStep title={t("flow.tax")} detail={formatPercentBps(snapshot?.taxRateBps)} />
                <FlowArrow />
                <FlowStep title={t("flow.gold")} detail={t("flow.goldDetail")} />
                <FlowArrow />
                <FlowStep title={t("flow.time")} detail={t("flow.timeDetail")} />
              </div>
              <p className="mt-4 text-sm font-medium leading-6 text-[#9facbf]">{t("mechanism.description")}</p>
            </div>
            <div className="grid grid-cols-2 gap-2 lg:grid-cols-1">
              <Metric label={t("labels.riskStatus")} value={riskLabel} tone={riskTone === "success" ? "success" : "warning"} />
              <Metric label={t("labels.marketPhase")} value={marketPhaseLabel} hint={host.renderSurface} />
              <Metric label={t("labels.taxRate")} value={formatPercentBps(snapshot?.taxRateBps)} hint={t("hints.buySellTax")} tone="primary" />
              <Metric label={t("labels.realtimeRatio")} value={formatPercentBps(snapshot?.realtimeXautBps)} hint={t("hints.ofXautPool")} tone="success" />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3">
          <div>
            <CardTitle>{t("sections.account")}</CardTitle>
            <p className="mt-2 text-sm leading-6 text-white/56">{t("sections.accountHint")}</p>
          </div>
          <Button variant="outline" size="sm" onClick={() => void loadData()}>
            <RefreshCcw className="h-4 w-4" />
            {t("actions.refresh")}
          </Button>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Metric label={t("labels.goldAgeBalance")} value={formatTokenAmount(snapshot?.tokenBalance, tokenDecimals)} hint={context.tokenSymbol} tone="primary" />
            <Metric label={t("labels.claimedGold")} value={formatTokenAmount(snapshot?.cumulativeClaimedXaut, xautDecimals)} hint={t("units.gold")} tone="success" />
            <Metric label={t("labels.currentStake")} value={formatTokenAmount(currentStakeAmount, tokenDecimals)} hint={context.tokenSymbol} />
            <Metric label={t("labels.currentWeight")} value={formatWeight(currentWeightBps, t)} hint={secondsToNextWeight > 0 ? formatDuration(secondsToNextWeight, t) : t("states.maxWeight")} tone="warning" />
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <DetailTile icon={<HandCoins className="h-4 w-4" />} label={t("labels.pendingStakingGold")} value={formatTokenAmount(snapshot?.pendingStakingXaut, xautDecimals)} detail={t("units.gold")} tone="success" />
            <DetailTile icon={<Gauge className="h-4 w-4" />} label={t("labels.compoundedGold")} value={formatTokenAmount(position.compoundedXaut, xautDecimals)} detail={t("hints.bookCompound")} tone="primary" />
            <DetailTile label={t("labels.bookPrincipal")} value={formatTokenAmount(position.bookPrincipal, tokenDecimals)} detail={context.tokenSymbol} />
            <DetailTile label={t("labels.effectiveStake")} value={formatTokenAmount(position.effectiveAmount, tokenDecimals)} detail={t("hints.weightedStake")} />
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>{t("sections.realtime")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <DetailTile label={t("labels.realtimePool")} value={formatTokenAmount(snapshot?.realtimePoolXaut, xautDecimals)} detail={t("units.gold")} />
              <DetailTile label={t("labels.myRealtimeGold")} value={formatTokenAmount(snapshot?.realtimePendingXaut, xautDecimals)} detail={t("units.gold")} tone="success" />
              <DetailTile label={t("labels.realtime24h")} value={formatTokenAmount(snapshot?.realtimeXautLast24h, xautDecimals)} detail={t("units.gold")} />
              <DetailTile label={t("labels.holderShare")} value={formatPercentBps(userHolderShareBps)} detail={t("hints.holderShare")} />
              <DetailTile label={t("labels.goldUsd")} value={formatTokenAmount(snapshot?.xautUsdPerGram, 18, 4)} detail={t("units.usdGram")} />
              <DetailTile label={t("labels.nextSettlement")} value={formatDuration(secondsToNextSettlement, t)} detail={formatDateTime(snapshot?.xautPriceUpdatedAt)} />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("sections.stakingDividend")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="grid gap-3 sm:grid-cols-2">
              <DetailTile label={t("labels.stakingPool")} value={formatTokenAmount(snapshot?.stakingPoolXaut, xautDecimals)} detail={t("units.gold")} />
              <DetailTile label={t("labels.myStakeShare")} value={formatPercentBps(userStakeShareBps)} detail={t("hints.effectiveShare")} tone="primary" />
              <DetailTile label={t("labels.myStakingDividend")} value={formatTokenAmount(snapshot?.pendingStakingXaut, xautDecimals)} detail={t("units.gold")} tone="success" />
              <DetailTile label={t("labels.estimatedApr")} value={formatPercentBps(snapshot?.estimatedStakingAprBps)} />
              <DetailTile label={t("labels.totalStaked")} value={formatTokenAmount(snapshot?.totalOriginalStaked, tokenDecimals)} detail={context.tokenSymbol} />
              <DetailTile label={t("labels.staking24h")} value={formatTokenAmount(snapshot?.stakingXautLast24h, xautDecimals)} detail={t("units.gold")} />
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{t("sections.actions")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {sdk.wallet.isWrongNetwork ? (
            <Alert tone="warning">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <span>{t("states.wrongNetwork", undefined, { chain: sdk.wallet.requiredChainLabel })}</span>
                <Button type="button" size="sm" variant="secondary" onClick={() => void handleSwitchNetwork()} disabled={!sdk.wallet.canSwitchChain || sdk.wallet.isSwitchingChain}>
                  {sdk.wallet.isSwitchingChain ? t("actions.switchingNetwork") : t("actions.switchNetwork")}
                </Button>
              </div>
            </Alert>
          ) : null}
          <div className="grid gap-3 lg:grid-cols-[0.95fr_1.05fr]">
            <div className="grid gap-3 sm:grid-cols-2">
              <ActionTile
                icon={<BadgeCheck className="h-4 w-4" />}
                title={t("actions.burnStakePass")}
                detail={formatTokenAmount(snapshot?.stakePassBurnAmount, tokenDecimals)}
                hint={snapshot?.hasStakePass ? t("states.stakePassReady") : position.everStaked ? t("states.stakeUsed") : t("states.needsStakePass")}
                buttonLabel={stakePassNeedsApproval ? t("actions.approve") : t("actions.burnStakePass")}
                state={activeActionState("stake-pass")}
                disabled={actionDisabled || !canBurnStakePass}
                onClick={() => void handleStakePass()}
              />
              <ActionTile
                icon={<ShieldCheck className="h-4 w-4" />}
                title={t("actions.burnClaimVoucher")}
                detail={formatTokenAmount(snapshot?.claimVoucherBurnAmount, tokenDecimals)}
                hint={snapshot?.claimVouchers && snapshot.claimVouchers > 0n ? t("states.voucherReady") : showUsedVoucherNotice ? t("states.voucherUsed") : t("states.needsVoucher")}
                buttonLabel={claimVoucherNeedsApproval ? t("actions.approve") : t("actions.burnClaimVoucher")}
                state={activeActionState("claim-voucher")}
                disabled={actionDisabled || !canBurnClaimVoucher}
                onClick={() => void handleClaimVoucher()}
              />
              <ActionTile
                icon={<HandCoins className="h-4 w-4" />}
                title={t("actions.claimStaking")}
                detail={formatTokenAmount(snapshot?.pendingStakingXaut, xautDecimals)}
                hint={snapshot?.claimVouchers && snapshot.claimVouchers > 0n ? t("states.voucherReady") : t("states.noVoucher")}
                buttonLabel={t("actions.claimStaking")}
                state={activeActionState("claim-staking")}
                disabled={actionDisabled || !snapshot?.claimVouchers || !hasClaimableStaking}
                onClick={() => void handleClaimStaking()}
              />
              <ActionTile
                icon={<Wallet className="h-4 w-4" />}
                title={t("actions.claimRealtime")}
                detail={formatTokenAmount(snapshot?.realtimePendingXaut, xautDecimals)}
                hint={hasRealtimeClaimable ? t("states.claimable") : t("states.noClaimable")}
                buttonLabel={t("actions.claimRealtime")}
                state={activeActionState("claim-realtime")}
                disabled={actionDisabled || !hasRealtimeClaimable}
                onClick={() => void handleClaimRealtime()}
              />
            </div>

            <div className="rounded-md border border-white/10 bg-black/20 p-3">
              <div className="grid gap-3 md:grid-cols-[1fr_0.85fr]">
                <div className="space-y-3">
                  <label className="block space-y-2">
                    <span className="text-sm font-semibold text-white">{t("labels.stakeAmount")}</span>
                    <Input value={stakeAmount} onChange={(event) => setStakeAmount(event.target.value)} inputMode="decimal" placeholder={formatTokenAmount(snapshot?.minimumStakeAmount, tokenDecimals)} />
                  </label>
                  <div className="grid grid-cols-4 gap-2">
                    {[25, 50, 75, 100].map((percent) => (
                      <Button
                        key={percent}
                        type="button"
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          if (!snapshot?.tokenBalance) return;
                          setStakeAmount(formatTokenAmount((snapshot.tokenBalance * BigInt(percent)) / 100n, tokenDecimals, 6));
                        }}
                        disabled={!snapshot?.tokenBalance}
                      >
                        {percent}%
                      </Button>
                    ))}
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <DetailTile label={t("labels.minimumStake")} value={formatTokenAmount(snapshot?.minimumStakeAmount, tokenDecimals)} detail={context.tokenSymbol} />
                    <DetailTile label={t("labels.allowance")} value={formatTokenAmount(snapshot?.allowance, tokenDecimals)} detail={stakeNeedsApproval ? t("states.approvalNeeded") : t("states.approvalReady")} tone={stakeNeedsApproval ? "warning" : "success"} />
                  </div>
                  {!stakeAmountValid && parsedStakeAmount > 0n ? <Alert tone="warning">{t("errors.stakeAmountTooSmall")}</Alert> : null}
                  <TxButton
                    className="w-full"
                    idleLabel={stakeNeedsApproval ? t("actions.approve") : t("actions.stake")}
                    state={activeActionState("stake")}
                    onClick={() => void handleStake()}
                    disabled={actionDisabled || !canStake || parsedStakeAmount <= 0n}
                  />
                </div>

                <div className="space-y-3">
                  <DetailTile icon={<Timer className="h-4 w-4" />} label={t("labels.stakingDays")} value={position.startedAt > 0n ? String(Math.floor((Math.floor(now / 1000) - Number(position.startedAt)) / 86400)) : "0"} detail={t("units.days")} />
                  <DetailTile icon={<LockKeyhole className="h-4 w-4" />} label={t("labels.noPenaltyCountdown")} value={formatDuration(secondsUntilNoPenalty, t)} detail={formatPercentBps(snapshot?.earlyUnlockPenaltyBps)} tone={secondsUntilNoPenalty > 0 ? "warning" : "success"} />
                  <TxButton
                    className="w-full"
                    idleLabel={t("actions.unlock")}
                    state={activeActionState("unlock")}
                    onClick={() => void handleUnlock()}
                    disabled={actionDisabled || !position.active}
                  />
                  <Alert tone={secondsUntilNoPenalty > 0 ? "warning" : "info"}>{secondsUntilNoPenalty > 0 ? t("notices.earlyUnlock") : t("notices.unlockFree")}</Alert>
                </div>
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card>
          <CardHeader>
            <CardTitle>{t("sections.buyback")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <DetailTile label={t("labels.defensePool")} value={formatTokenAmount(snapshot?.buybackPoolAvailable, 18)} detail={t("units.reserveAsset")} tone="warning" />
            <DetailTile label={t("labels.lastBuyback")} value={lastBuybackSummary} />
            <DetailTile label={t("labels.buybackCount")} value={snapshot?.buybackCount?.toString() ?? "-"} />
            <DetailTile label={t("labels.totalBuybackTokens")} value={formatTokenAmount(snapshot?.totalBuybackStakeTokens, tokenDecimals)} detail={context.tokenSymbol} />
            <DetailTile label={t("labels.currentTrigger")} value={snapshot?.currentDefenseTriggered ? t("states.yes") : t("states.no")} tone={snapshot?.currentDefenseTriggered ? "warning" : "success"} />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("sections.global")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <DetailTile label={t("labels.totalTax")} value={formatTokenAmount(snapshot?.totalTaxReported, 18)} detail={t("units.taxAsset")} />
            <DetailTile label={t("labels.totalGoldDividend")} value={formatTokenAmount((snapshot?.totalRealtimeXautDeposited ?? 0n) + (snapshot?.totalStakingXautDeposited ?? 0n), xautDecimals)} detail={t("units.gold")} tone="success" />
            <DetailTile label={t("labels.stakingPool")} value={formatTokenAmount(snapshot?.stakingPoolXaut, xautDecimals)} detail={t("units.gold")} />
            <DetailTile label={t("labels.realtimePool")} value={formatTokenAmount(snapshot?.realtimePoolXaut, xautDecimals)} detail={t("units.gold")} />
            <DetailTile icon={<Flame className="h-4 w-4" />} label={t("labels.totalBurned")} value={formatTokenAmount(snapshot?.totalBurnedStakeTokens, tokenDecimals)} detail={context.tokenSymbol} tone="warning" />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>{t("sections.holding")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <DetailTile label={t("labels.holdingDays")} value={String(holdingDays)} detail={t("units.days")} />
            <DetailTile label={t("labels.holdingLevel")} value={holdingLevelTitle(holdingLevel, t)} detail={holdingLevelDetail(holdingLevel, t)} tone="primary" />
            <DetailTile label={t("labels.levelBenefits")} value={holdingLevelBenefit(holdingLevel, t)} />
            <DetailTile label={t("labels.vault")} value={<AddressLink address={context.vaultAddress} explorerBaseUrl={context.explorerBaseUrl} />} tone="muted" />
            <DetailTile label={t("labels.token")} value={<AddressLink address={context.tokenAddress} explorerBaseUrl={context.explorerBaseUrl} label={context.tokenSymbol} />} tone="muted" />
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function FlowStep({ title, detail }: { title: string; detail: string }) {
  return (
    <div className="min-w-0 rounded-md border border-white/10 bg-white/[0.035] px-3 py-3 text-center">
      <div className="truncate text-sm font-semibold text-white">{title}</div>
      <div className="mt-1 truncate text-xs font-medium text-[#8d9caf]">{detail}</div>
    </div>
  );
}

function FlowArrow() {
  return (
    <div className="hidden min-h-16 place-items-center text-[#f0b90b] sm:grid" aria-hidden="true">
      <Unlock className="h-4 w-4" />
    </div>
  );
}

function ActionTile({
  icon,
  title,
  detail,
  hint,
  buttonLabel,
  state,
  disabled,
  onClick,
}: {
  icon: ReactNode;
  title: string;
  detail: string;
  hint: string;
  buttonLabel: string;
  state: TxButtonState;
  disabled: boolean;
  onClick: () => void;
}) {
  return (
    <div className="rounded-md border border-white/10 bg-black/20 p-3">
      <div className="flex items-start gap-2 text-sm font-semibold leading-5 text-white">
        <span className="text-[#f0b90b]">{icon}</span>
        <span className="min-w-0 break-words">{title}</span>
      </div>
      <div className="mt-2 break-words text-xl font-semibold text-white">{detail}</div>
      <div className="mt-1 min-h-10 text-xs leading-5 text-[#8d9caf]">{hint}</div>
      <TxButton className="mt-3 w-full" idleLabel={buttonLabel} state={state} disabled={disabled} onClick={onClick} />
    </div>
  );
}

function secondsUntilNextWeight(startedAt: bigint, nowMs: number) {
  if (startedAt <= 0n) return 0;
  const elapsed = Math.max(0, Math.floor(nowMs / 1000) - Number(startedAt));
  if (elapsed < 3 * 86400) return 3 * 86400 - elapsed;
  if (elapsed < 7 * 86400) return 7 * 86400 - elapsed;
  if (elapsed < 15 * 86400) return 15 * 86400 - elapsed;
  return 0;
}

function formatWeight(weightBps: bigint | undefined, t: (key: string, fallback?: string, params?: Record<string, string | number>) => string) {
  const value = Number(weightBps ?? 0n) / 10_000;
  return t("units.multiplier", undefined, { value: value.toLocaleString(undefined, { maximumFractionDigits: 2 }) });
}

function formatDuration(seconds: number, t: (key: string, fallback?: string, params?: Record<string, string | number>) => string) {
  if (seconds <= 0) return t("states.ready");
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return t("duration.daysHours", undefined, { days, hours });
  if (hours > 0) return t("duration.hoursMinutes", undefined, { hours, minutes });
  return t("duration.minutes", undefined, { minutes });
}

function getHoldingLevel(days: number) {
  if (days >= 30) return 3;
  if (days >= 15) return 2;
  if (days >= 7) return 1;
  return 0;
}

function holdingLevelTitle(level: number, t: (key: string, fallback?: string, params?: Record<string, string | number>) => string) {
  if (level >= 3) return t("levels.3.title");
  if (level === 2) return t("levels.2.title");
  if (level === 1) return t("levels.1.title");
  return t("levels.0.title");
}

function holdingLevelDetail(level: number, t: (key: string, fallback?: string, params?: Record<string, string | number>) => string) {
  if (level >= 3) return t("levels.3.detail");
  if (level === 2) return t("levels.2.detail");
  if (level === 1) return t("levels.1.detail");
  return t("levels.0.detail");
}

function holdingLevelBenefit(level: number, t: (key: string, fallback?: string, params?: Record<string, string | number>) => string) {
  if (level >= 3) return t("levels.3.benefit");
  if (level === 2) return t("levels.2.benefit");
  if (level === 1) return t("levels.1.benefit");
  return t("levels.0.benefit");
}
