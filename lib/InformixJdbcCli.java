import java.io.*;
import java.nio.charset.StandardCharsets;
import java.sql.*;

public class InformixJdbcCli {
    public static void main(String[] args) {
        if (args.length < 2) {
            System.err.println("Usage: java InformixJdbcCli <jdbcUrl> <sql> [param1] [param2] ...");
            System.exit(1);
        }

        String jdbcUrl = args[0];
        String sql = args[1];

        try {
            Class.forName("com.informix.jdbc.IfxDriver");
            DriverManager.setLoginTimeout(3);
            try (Connection conn = DriverManager.getConnection(jdbcUrl);
                 PreparedStatement stmt = conn.prepareStatement(sql)) {

                stmt.setFetchSize(1000);
                for (int i = 2; i < args.length; i++) {
                    stmt.setString(i - 1, args[i]);
                }

                try (ResultSet rs = stmt.executeQuery()) {
                    ResultSetMetaData md = rs.getMetaData();
                    int numCols = md.getColumnCount();
                    String[] colNames = new String[numCols];
                    for (int i = 1; i <= numCols; i++) {
                        colNames[i - 1] = escapeJson(md.getColumnLabel(i));
                    }

                    StringBuilder json = new StringBuilder(65536);
                    json.append("[");
                    int rowCount = 0;

                    while (rs.next()) {
                        if (rowCount > 0) json.append(",");
                        json.append("{");
                        for (int i = 1; i <= numCols; i++) {
                            if (i > 1) json.append(",");
                            json.append("\"").append(colNames[i - 1]).append("\":");
                            Object value = rs.getObject(i);
                            if (value == null) {
                                json.append("null");
                            } else if (value instanceof Number || value instanceof Boolean) {
                                json.append(value);
                            } else {
                                String s = value.toString().trim();
                                json.append("\"").append(escapeJson(s)).append("\"");
                            }
                        }
                        json.append("}");
                        rowCount++;
                    }
                    json.append("]");

                    PrintStream out = new PrintStream(System.out, true, StandardCharsets.UTF_8);
                    out.println(json.toString());
                    out.flush();
                }
            }
        } catch (Exception e) {
            PrintStream err = new PrintStream(System.err, true, StandardCharsets.UTF_8);
            err.println("JDBC_ERROR: " + e.getMessage());
            err.flush();
            System.exit(2);
        }
    }

    private static String escapeJson(String input) {
        if (input == null) return "";
        StringBuilder sb = new StringBuilder(input.length() + 8);
        for (int i = 0; i < input.length(); i++) {
            char c = input.charAt(i);
            switch (c) {
                case '\\': sb.append("\\\\"); break;
                case '"':  sb.append("\\\""); break;
                case '\b': sb.append("\\b");  break;
                case '\f': sb.append("\\f");  break;
                case '\n': sb.append("\\n");  break;
                case '\r': sb.append("\\r");  break;
                case '\t': sb.append("\\t");  break;
                default:
                    if (c < 0x20) {
                        sb.append(String.format("\\u%04x", (int) c));
                    } else {
                        sb.append(c);
                    }
            }
        }
        return sb.toString();
    }
}
