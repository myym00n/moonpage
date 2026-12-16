package local.verbtrainer.app;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Color;
import android.os.Build;
import android.view.View;

public final class ThemePreference {
    public static final String[] OPTIONS = {"paper", "ink", "moon"};
    public static final String[] LABELS = {"Чёрное на белом", "Белое на чёрном", "Цветная · Лунная"};

    private ThemePreference() {}

    private static SharedPreferences settings(Context context) {
        return context.getSharedPreferences("moonpage_display", Context.MODE_PRIVATE);
    }

    public static String stored(Context context) {
        return settings(context).getString("theme", "");
    }

    public static String current(Context context) {
        String choice = stored(context);
        if (!choice.isEmpty()) return choice;
        int mode = context.getResources().getConfiguration().uiMode & Configuration.UI_MODE_NIGHT_MASK;
        return mode == Configuration.UI_MODE_NIGHT_YES ? "ink" : "paper";
    }

    public static void save(Context context, String choice) {
        for (String value : OPTIONS) {
            if (value.equals(choice)) settings(context).edit().putString("theme", choice).apply();
        }
    }

    public static int background(String theme) {
        if ("moon".equals(theme)) return Color.rgb(25, 22, 43);
        return "ink".equals(theme) ? Color.BLACK : Color.WHITE;
    }

    public static boolean isLight(String theme) {
        return "paper".equals(theme);
    }

    public static int barFlags(String theme) {
        if (!isLight(theme)) return 0;
        int flags = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        return flags;
    }

    public static void applyBars(Activity activity, String theme) {
        int background = background(theme);
        activity.getWindow().setStatusBarColor(background);
        activity.getWindow().setNavigationBarColor(Build.VERSION.SDK_INT >= Build.VERSION_CODES.O ? background : Color.BLACK);
        activity.getWindow().getDecorView().setSystemUiVisibility(barFlags(theme));
    }
}
